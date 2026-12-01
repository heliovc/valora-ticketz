import {
  aguardarConfirmacao,
  botDaAcao,
  motivoDoEnvioPerdido,
  motivoDoErroDeEnvio,
  produtoDoBot,
  textoDaFalha,
  botDeveResponder,
  quemRespondeNoNumero,
  decidirAgendamento,
  decidirExecucao,
  ehAcaoSilenciosa,
  escolherResponsavel,
  JANELA_ANTI_DUPLICIDADE_SEGUNDOS,
  clienteRespondeuDesde
} from "../funnelActionRules";

/**
 * Automação do funil: o card entra numa lista e o CRM age sozinho.
 *
 * Cada caso aqui é um jeito de a automação constranger o cliente do cliente —
 * mandar duas vezes, agir sobre quem já saiu da lista, tocar o telefone de
 * alguém às três da manhã — ou de o bot atropelar o atendente humano.
 */
const AGORA = new Date("2026-09-13T14:00:00Z");

const acao = (extra: Record<string, unknown> = {}) => ({
  id: 1,
  tipo: "mensagem",
  config: { mensagem: "Oi {{firstname}}, tudo certo?" },
  atrasoMinutos: 0,
  umaVezSo: true,
  soHorarioComercial: true,
  ativo: true,
  companyId: 7,
  ...extra
});

describe("agendar a ação", () => {
  it("agenda quando a ação é válida e é a primeira vez", () => {
    expect(decidirAgendamento(acao(), 7, null, AGORA)).toEqual({
      agendar: true,
      imediato: false
    });
  });

  it("ação desligada não agenda", () => {
    expect(decidirAgendamento(acao({ ativo: false }), 7, null, AGORA)).toEqual({
      agendar: false,
      motivo: "ação desligada"
    });
  });

  it("🚨 automação de OUTRA empresa nunca age nesta", () => {
    const d = decidirAgendamento(acao({ companyId: 99 }), 7, null, AGORA);
    expect(d).toEqual({ agendar: false, motivo: "automação de outra empresa" });
  });

  it("mensagem sem texto não agenda", () => {
    const d = decidirAgendamento(acao({ config: { mensagem: "  " } }), 7, null, AGORA);
    expect(d.agendar).toBe(false);
  });

  it("tipo desconhecido é ignorado em vez de quebrar", () => {
    // Ação gravada por uma versão mais nova do painel não pode derrubar o
    // executor de uma versão mais velha do servidor.
    const d = decidirAgendamento(acao({ tipo: "mover_lista" }), 7, null, AGORA);
    expect(d).toEqual({ agendar: false, motivo: "tipo desconhecido: mover_lista" });
  });

  it("'só na primeira vez' não repete", () => {
    const d = decidirAgendamento(acao(), 7, { createdAt: new Date("2026-09-01") }, AGORA);
    expect(d.agendar).toBe(false);
  });

  it("'só na primeira vez' tenta de novo se o envio anterior falhou ou foi descartado", () => {
    const falhou = { createdAt: new Date("2026-09-01"), sentAt: null, skippedReason: "falha: Error: Connection Closed" };
    expect(decidirAgendamento(acao(), 7, falhou, AGORA).agendar).toBe(true);
    const descartado = { createdAt: new Date("2026-09-01"), sentAt: null, skippedReason: "o cliente já respondeu" };
    expect(decidirAgendamento(acao(), 7, descartado, AGORA).agendar).toBe(true);
  });

  it("'só na primeira vez' não repete o que saiu nem o que ainda está na fila", () => {
    const saiu = { createdAt: new Date("2026-09-01"), sentAt: new Date("2026-09-01"), skippedReason: null };
    expect(decidirAgendamento(acao(), 7, saiu, AGORA).agendar).toBe(false);
    const naFila = { createdAt: new Date("2026-09-01"), sentAt: null, skippedReason: null };
    expect(decidirAgendamento(acao(), 7, naFila, AGORA).agendar).toBe(false);
  });

  it("falha há menos de um minuto não dispara de novo (dois cliques seguidos)", () => {
    const faz30s = { createdAt: new Date(AGORA.getTime() - 30_000), skippedReason: "falha: x" };
    expect(decidirAgendamento(acao(), 7, faz30s, AGORA).agendar).toBe(false);
  });

  it("sem 'só na primeira vez', repete — mas não dois cliques seguidos", () => {
    const faz30s = new Date(AGORA.getTime() - 30_000);
    expect(
      decidirAgendamento(acao({ umaVezSo: false }), 7, { createdAt: faz30s }, AGORA).agendar
    ).toBe(false);

    const faz2min = new Date(AGORA.getTime() - 2 * 60_000);
    expect(
      decidirAgendamento(acao({ umaVezSo: false }), 7, { createdAt: faz2min }, AGORA).agendar
    ).toBe(true);
  });

  it("a janela anti-duplicidade é de um minuto", () => {
    expect(JANELA_ANTI_DUPLICIDADE_SEGUNDOS).toBe(60);
  });

  it("🚨 ligar o bot sem atraso roda NA HORA, fora da fila", () => {
    // É o que faz o bot responder a PRIMEIRA mensagem de uma conversa nova. Se
    // isso virar `imediato: false`, a mensagem passa pelo bot com a chave ainda
    // desligada e o cliente fica sem resposta.
    const d = decidirAgendamento(acao({ tipo: "bot_ligar", config: {} }), 7, null, AGORA);
    expect(d).toEqual({ agendar: true, imediato: true });
  });

  it("ligar o bot COM atraso vai para a fila", () => {
    const d = decidirAgendamento(
      acao({ tipo: "bot_ligar", config: {}, atrasoMinutos: 5 }),
      7,
      null,
      AGORA
    );
    expect(d).toEqual({ agendar: true, imediato: false });
  });

  it("mensagem nunca é imediata — sempre passa pela fila limitada", () => {
    // A fila tem limitador porque disparo automático é o que queima número de
    // WhatsApp.
    expect(decidirAgendamento(acao(), 7, null, AGORA)).toEqual({
      agendar: true,
      imediato: false
    });
  });
});

describe("executar a ação", () => {
  const base = {
    tipo: "mensagem",
    aindaNaLista: true,
    exigeLista: true,
    respeitaExpediente: true,
    dentroDoExpediente: true,
    postergacoes: 0,
    maxPostergacoes: 192
  };

  it("executa quando o card está na lista e o expediente está aberto", () => {
    expect(decidirExecucao(base)).toEqual({ acao: "executar" });
  });

  it("descarta o que já estava agendado quando a ação foi desligada", () => {
    expect(decidirExecucao({ ...base, ativo: false })).toEqual({
      acao: "descartar",
      motivo: "ação desligada"
    });
  });

  it("segue executando com a ação ligada ou sem a informação", () => {
    expect(decidirExecucao({ ...base, ativo: true })).toEqual({ acao: "executar" });
    expect(decidirExecucao({ ...base, ativo: null })).toEqual({ acao: "executar" });
  });

  it("🚨 card que saiu da lista não recebe nada", () => {
    expect(decidirExecucao({ ...base, aindaNaLista: false })).toEqual({
      acao: "descartar",
      motivo: "card saiu da lista antes da execução"
    });
  });

  it("follow-up da Entrada não cobra quem ainda não foi respondido", () => {
    // O cliente escreveu e ninguém respondeu: quem deve resposta somos nós.
    expect(
      decidirExecucao({ ...base, exigeLista: false, soSemResposta: true, semNossaResposta: true })
    ).toEqual({ acao: "descartar", motivo: "ninguém respondeu o cliente ainda" });
    // Sem a caixa marcada, a ação segue o caminho normal.
    expect(
      decidirExecucao({ ...base, exigeLista: false, semNossaResposta: true })
    ).toEqual({ acao: "executar" });
  });

  it("follow-up de silêncio não sai para quem acabou de responder", () => {
    // "Ainda está aí?" depois de o cliente escrever é constrangedor.
    expect(
      decidirExecucao({ ...base, soSemResposta: true, clienteRespondeu: true })
    ).toEqual({
      acao: "descartar",
      motivo: "o cliente respondeu antes do follow-up"
    });
    expect(
      decidirExecucao({ ...base, soSemResposta: true, clienteRespondeu: false })
    ).toEqual({ acao: "executar" });
    // Mensagem comum da lista não liga para isso.
    expect(
      decidirExecucao({ ...base, soSemResposta: false, clienteRespondeu: true })
    ).toEqual({ acao: "executar" });
  });

  it("conversa nova não exige lista", () => {
    // A automação da Entrada não pertence a lista nenhuma; exigir uma
    // descartaria todas.
    expect(
      decidirExecucao({ ...base, exigeLista: false, aindaNaLista: false })
    ).toEqual({ acao: "executar" });
  });

  it("mensagem fora do expediente é adiada, não descartada", () => {
    expect(decidirExecucao({ ...base, dentroDoExpediente: false })).toEqual({
      acao: "postergar"
    });
  });

  it("mensagem adiada tempo demais é descartada em vez de perseguir o contato", () => {
    const d = decidirExecucao({
      ...base,
      dentroDoExpediente: false,
      postergacoes: 192
    });
    expect(d).toEqual({ acao: "descartar", motivo: "expediente fechado por tempo demais" });
  });

  it("🚨 ligar o bot IGNORA o expediente", () => {
    // Adiar "ligue o bot" até as 9h deixaria o cliente sem resposta a noite
    // inteira — o oposto do que o bot existe para fazer.
    expect(
      decidirExecucao({ ...base, tipo: "bot_ligar", dentroDoExpediente: false })
    ).toEqual({ acao: "executar" });
  });

  it("desligar o bot também ignora o expediente", () => {
    expect(
      decidirExecucao({ ...base, tipo: "bot_desligar", dentroDoExpediente: false })
    ).toEqual({ acao: "executar" });
  });

  it("ações de bot são silenciosas; mensagem não é", () => {
    expect(ehAcaoSilenciosa("bot_ligar")).toBe(true);
    expect(ehAcaoSilenciosa("bot_desligar")).toBe(true);
    expect(ehAcaoSilenciosa("mensagem")).toBe(false);
  });
});

describe("o bot responde nesta conversa?", () => {
  it("sem decisão da conversa, segue a empresa", () => {
    expect(botDeveResponder(null, true)).toBe(true);
    expect(botDeveResponder(null, false)).toBe(false);
    expect(botDeveResponder(undefined, true)).toBe(true);
  });

  it("🚨 conversa desligada vence a empresa ligada", () => {
    // O caso que mais importa: humano assumiu, o bot precisa calar. Bot
    // respondendo por cima do atendente é o erro que o cliente percebe na hora.
    expect(botDeveResponder(false, true)).toBe(false);
  });

  it("🚨 empresa desligada desliga todos os cards, até os ligados pela lista", () => {
    expect(botDeveResponder(true, false)).toBe(false);
    expect(botDeveResponder(null, false)).toBe(false);
  });
});

describe("ação Mover para a lista (27/10/2026)", () => {
  const base = { id: 1, companyId: 7, ativo: true, umaVezSo: true, atrasoMinutos: 0 };
  it("é conhecida e roda na hora, sem esperar expediente", () => {
    const d = decidirAgendamento({ ...base, tipo: "mover", config: { tagId: 12 } }, 7, null);
    expect(d).toEqual({ agendar: true, imediato: true });
  });
  it("sem lista de destino não agenda", () => {
    const d = decidirAgendamento({ ...base, tipo: "mover", config: {} }, 7, null);
    expect(d).toEqual({ agendar: false, motivo: "ação de mover sem lista de destino" });
  });
});

describe("ação Pôr etiqueta (09/11/2026)", () => {
  const base = { id: 1, companyId: 7, ativo: true, umaVezSo: true, atrasoMinutos: 0 };
  it("é conhecida, silenciosa e roda na hora", () => {
    expect(ehAcaoSilenciosa("etiqueta")).toBe(true);
    const d = decidirAgendamento({ ...base, tipo: "etiqueta", config: { tagId: 75 } }, 7, null);
    expect(d).toEqual({ agendar: true, imediato: true });
  });
  it("sem etiqueta escolhida não agenda", () => {
    const d = decidirAgendamento({ ...base, tipo: "etiqueta", config: {} }, 7, null);
    expect(d).toEqual({ agendar: false, motivo: "ação de etiqueta sem etiqueta escolhida" });
  });
});

describe("qual bot a ação controla", () => {
  it("ação antiga, sem escolha, continua no bot de atendimento", () => {
    expect(botDaAcao(undefined)).toBe("atendimento");
    expect(botDaAcao({ instrucao: "foco em preço" })).toBe("atendimento");
  });

  it("ação marcada para a Val Vendas controla a Val Vendas", () => {
    expect(botDaAcao({ bot: "val_vendas" })).toBe("val_vendas");
  });

  it("valor desconhecido não vira Val Vendas por engano", () => {
    expect(botDaAcao({ bot: "outro" })).toBe("atendimento");
  });

  it("Val em triagem (Entrada, 11/11/2026): bot próprio, sem produto fixo", () => {
    expect(botDaAcao({ bot: "val_triagem" })).toBe("val_triagem");
    expect(produtoDoBot("val_triagem")).toBeNull();
  });
});

describe("quem responde em cada número", () => {
  const estado = {
    numerosDaValVendas: [5],
    valVendasLigada: true,
    atendimentoLigado: true,
    atendimentoTemModelo: true
  };

  it("número da Val Vendas é dela, mesmo com o bot de atendimento ligado", () => {
    expect(quemRespondeNoNumero(5, estado)).toEqual({ bot: "val_vendas", ligado: true });
  });

  it("Val Vendas desligada no número dela: o bot de atendimento não assume", () => {
    expect(quemRespondeNoNumero(5, { ...estado, valVendasLigada: false })).toEqual({
      bot: "val_vendas",
      ligado: false
    });
  });

  it("os demais números ficam com o bot de atendimento", () => {
    expect(quemRespondeNoNumero(9, estado)).toEqual({ bot: "atendimento", ligado: true });
  });

  it("sem modelo configurado ninguém responde, mesmo com a chave ligada", () => {
    expect(quemRespondeNoNumero(9, { ...estado, atendimentoTemModelo: false })).toEqual({
      bot: "nenhum",
      ligado: false
    });
  });
});

describe("passagem para uma pessoa (V2 Elo Eventos)", () => {
  it("rodízio passa para a próxima depois da última", () => {
    expect(escolherResponsavel([5, 7, 9], "rodizio", 5)).toBe(7);
    expect(escolherResponsavel([5, 7, 9], "rodizio", 9)).toBe(5);
  });

  it("rodízio começa pela primeira quando a última saiu da equipe", () => {
    expect(escolherResponsavel([5, 7], "rodizio", 42)).toBe(5);
    expect(escolherResponsavel([5, 7], "rodizio", null)).toBe(5);
  });

  it("fixo é sempre a primeira pessoa", () => {
    expect(escolherResponsavel([7, 5], "fixo", 7)).toBe(7);
  });

  it("sem ninguém marcado não escolhe — quem chama cai no dono", () => {
    expect(escolherResponsavel([], "rodizio", 3)).toBeNull();
  });

  it("atribuir não fala com o cliente: roda na hora, fora do expediente também", () => {
    expect(ehAcaoSilenciosa("atribuir")).toBe(true);
  });

  const base = {
    tipo: "email",
    aindaNaLista: true,
    exigeLista: false,
    respeitaExpediente: false,
    dentroDoExpediente: true,
    postergacoes: 0,
    maxPostergacoes: 3
  };

  it("reaviso some quando a equipe já atendeu", () => {
    expect(decidirExecucao({ ...base, soSemAtendimento: true, equipeAtendeu: true })).toEqual({
      acao: "descartar",
      motivo: "a equipe já atendeu"
    });
  });

  it("reaviso sai quando ninguém atendeu", () => {
    expect(decidirExecucao({ ...base, soSemAtendimento: true, equipeAtendeu: false })).toEqual({ acao: "executar" });
  });

  it("sem a condição, o e-mail sai mesmo com a equipe atendendo", () => {
    expect(decidirExecucao({ ...base, equipeAtendeu: true })).toEqual({ acao: "executar" });
  });
});

describe("o cliente respondeu desde que o follow-up foi agendado? (29/10/2026)", () => {
  const agendado = new Date("2026-10-29T12:00:00Z");
  const depois = new Date("2026-10-29T12:05:00Z");
  const antes = new Date("2026-10-29T11:00:00Z");

  it("respondeu pelo WhatsApp comum (QR) — o caso que deixava o follow-up sair", () => {
    expect(clienteRespondeuDesde({ lastClientMessageAt: depois, lastInboundAt: null }, agendado)).toBe(true);
  });

  it("respondeu pelo Oficial", () => {
    expect(clienteRespondeuDesde({ lastClientMessageAt: null, lastInboundAt: depois }, agendado)).toBe(true);
  });

  it("última mensagem dele é anterior ao agendamento: não respondeu", () => {
    expect(clienteRespondeuDesde({ lastClientMessageAt: antes, lastInboundAt: antes }, agendado)).toBe(false);
    expect(clienteRespondeuDesde({}, agendado)).toBe(false);
  });

  it("sem data de agendamento não conclui nada", () => {
    expect(clienteRespondeuDesde({ lastClientMessageAt: depois }, null)).toBe(false);
  });
});

describe("bot da Val Saúde na automação", () => {
  it("a ação diz qual bot controla", () => {
    expect(botDaAcao({ bot: "val_saude" })).toBe("val_saude");
    expect(botDaAcao({ bot: "val_vendas" })).toBe("val_vendas");
    expect(botDaAcao({})).toBe("atendimento");
    expect(botDaAcao({ bot: "outro" })).toBe("atendimento");
  });

  it("cada bot de vendas aponta o seu produto", () => {
    expect(produtoDoBot("val_saude")).toBe("valora_saude");
    expect(produtoDoBot("val_vendas")).toBe("elo_eventos");
    expect(produtoDoBot("val_vale_presente")).toBe("vale_presente");
    expect(produtoDoBot("atendimento")).toBeNull();
    expect(botDaAcao({ bot: "val_vale_presente" })).toBe("val_vale_presente");
    expect(produtoDoBot("val_site")).toBe("site_profissional");
    expect(botDaAcao({ bot: "val_site" })).toBe("val_site");
  });
});

describe("envio que não saiu de verdade", () => {
  const semEspera = async () => undefined;

  it("confirma assim que a mensagem aparece na conversa", async () => {
    let consultas = 0;
    const r = await aguardarConfirmacao(
      async () => {
        consultas += 1;
        return { confirmado: consultas === 3, erro: null };
      },
      30,
      semEspera
    );
    expect(r.confirmado).toBe(true);
    expect(consultas).toBe(3);
  });

  it("para na hora quando a gravação avisa o erro, sem gastar as tentativas", async () => {
    let consultas = 0;
    const r = await aguardarConfirmacao(
      async () => {
        consultas += 1;
        return { confirmado: false, erro: "ERR_WAPP_CONTACT_NOT_FOUND" };
      },
      30,
      semEspera
    );
    expect(r).toEqual({ confirmado: false, erro: "ERR_WAPP_CONTACT_NOT_FOUND" });
    expect(consultas).toBe(1);
  });

  it("desiste depois das tentativas e não confirma", async () => {
    const r = await aguardarConfirmacao(
      async () => ({ confirmado: false, erro: null }),
      3,
      semEspera
    );
    expect(r).toEqual({ confirmado: false, erro: null });
  });

  it("explica número sem WhatsApp em português, não com o código do erro", () => {
    expect(motivoDoEnvioPerdido("Error: ERR_WAPP_CONTACT_NOT_FOUND")).toBe(
      "o número não tem WhatsApp (telefone fixo, por exemplo)"
    );
    expect(motivoDoEnvioPerdido(null)).toBe("o WhatsApp não confirmou o envio da mensagem");
  });

  it("WhatsApp desconectado vira frase; erro desconhecido segue como veio", () => {
    expect(motivoDoErroDeEnvio("ERR_WAPP_NOT_INITIALIZED")).toBe("a conexão do WhatsApp está desligada");
    expect(motivoDoErroDeEnvio("Connection Closed")).toBe("a conexão do WhatsApp está desligada");
    expect(motivoDoErroDeEnvio("ERR_NO_DEF_WAPP_FOUND")).toBe("a conexão do WhatsApp está desligada");
    expect(motivoDoErroDeEnvio("algo novo")).toBe("algo novo");
  });

  it("não repete o prefixo de falha", () => {
    expect(textoDaFalha("sem conexão")).toBe("falha: sem conexão");
    expect(textoDaFalha("falha: sem conexão")).toBe("falha: sem conexão");
  });
});
