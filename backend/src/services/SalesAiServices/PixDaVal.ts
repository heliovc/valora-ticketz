import axios from "axios";
import Company from "../../models/Company";
import Contact from "../../models/Contact";
import { SalesAiConfig } from "../../models/SalesAi";
import Ticket from "../../models/Ticket";
import { logger } from "../../utils/logger";
import { notificarValoraPorEmail } from "../TagServices/notificarValora";
import { avisarNoProprioWhatsapp } from "../WbotServices/AvisoNoProprioWhatsapp";
import { mensagemDoPix, NOME_DO_BOT_DE_VENDAS, pixPermitido, produtoDaConversa, reais } from "./salesAiRules";

/**
 * Pix da venda pela Val (Hélio, 01/12/2026 — Site Profissional): a Val fecha o
 * valor com o lead e escreve `[[PIX valor=599]]`. A Valora emite a cobrança na
 * conta Inter (subconta configurada no painel) e o lead recebe o valor e o
 * copia-e-cola nesta conversa. Quando o Pix cai, a Valora chama
 * `/valora-internal/vendas/venda-paga`: o card vai para "Site Contratado" e o
 * Hélio recebe o aviso no WhatsApp.
 *
 * A faixa de preço é garantida aqui, não só na playbook: fora dela não cobra.
 * Uma cobrança aberta por conversa e valor — a Valora reaproveita a pendente.
 * Falha nunca derruba a conversa: vira aviso para o Hélio cobrar à mão.
 */

export interface PixEmitido {
  copiaECola: string;
  vencimento: string | null;
  valor: number;
  reaproveitado: boolean;
}

async function avisarParaCobrarAMao(ticket: Ticket, contato: Contact, motivo: string): Promise<void> {
  const empresa = await Company.findByPk(ticket.companyId, { attributes: ["id", "externalId"] }).catch(() => null);
  if (!empresa?.externalId) return;
  await notificarValoraPorEmail({
    tenantId: empresa.externalId,
    ticketId: ticket.id,
    contatoNome: contato.name || "",
    contatoNumero: contato.number || "",
    gatilho: `${NOME_DO_BOT_DE_VENDAS[produtoDaConversa(ticket.salesSource)]}: Pix não saiu`,
    observacao: `${motivo} Confira a conversa e, se for o caso, cobre pelo botão "Cobrar" do chat.`
  }).catch(err => logger.error({ ticketId: ticket.id, err: err?.message }, "[val-pix] aviso por e-mail falhou"));
}

/** Pede a cobrança à Valora. Nulo = não deu (já registrado e avisado). */
export async function emitirPixDaVenda(ticket: Ticket, contato: Contact, valorPedido: number | null): Promise<PixEmitido | null> {
  const produto = produtoDaConversa(ticket.salesSource);
  const regra = pixPermitido(ticket.salesSource, valorPedido);
  if (regra.ok === false) {
    logger.warn(`[val-pix] ticket ${ticket.id}: Pix recusado — ${regra.motivo}`);
    // Produto sem Pix é só a Val errando o marcador; valor fora da faixa precisa do Hélio.
    if (ticket.salesSource === "site_profissional") {
      await avisarParaCobrarAMao(ticket, contato, `A Val tentou cobrar fora da faixa autorizada (${regra.motivo}). Nada foi cobrado.`);
    }
    return null;
  }
  const empresa = await Company.findByPk(ticket.companyId, { attributes: ["id", "externalId"] });
  const base = process.env.VALORA_INTERNAL_URL;
  const segredo = process.env.VALORA_INTERNAL_SECRET;
  if (!empresa?.externalId || !base || !segredo) {
    logger.warn(`[val-pix] ticket ${ticket.id}: sem tenant ou ligação com a Valora para emitir o Pix`);
    await avisarParaCobrarAMao(ticket, contato, `O lead fechou por ${reais(regra.valor)}, mas o sistema não conseguiu emitir o Pix.`);
    return null;
  }
  try {
    const { data } = await axios.post(
      `${base.replace(/\/$/, "")}/internal/crm/cobrar-pix`,
      {
        tenantId: empresa.externalId,
        ticketId: ticket.id,
        valor: regra.valor,
        produto,
        contatoNome: contato.name || "",
        contatoNumero: contato.number || ""
      },
      { headers: { "x-internal-secret": segredo }, timeout: 45000 }
    );
    const copiaECola = String(data?.copiaECola || "").trim();
    if (!copiaECola) throw new Error("a Valora não devolveu o copia-e-cola");
    logger.info(`[val-pix] ticket ${ticket.id}: Pix de ${reais(regra.valor)} ${data?.reaproveitado ? "reenviado" : "emitido"}`);
    return {
      copiaECola,
      vencimento: data?.vencimento ? String(data.vencimento) : null,
      valor: regra.valor,
      reaproveitado: !!data?.reaproveitado
    };
  } catch (err: any) {
    logger.error(
      { ticketId: ticket.id, status: err?.response?.status, detalhe: err?.response?.data },
      `[val-pix] emissão do Pix falhou: ${err?.message}`
    );
    await avisarParaCobrarAMao(ticket, contato, `O lead fechou por ${reais(regra.valor)}, mas a emissão do Pix falhou.`);
    return null;
  }
}

/**
 * Emite e manda ao lead, pelo canal do card (`enviar` já grava a mensagem).
 * Duas mensagens: o valor e, sozinho, o copia-e-cola.
 */
export async function enviarPixDaVenda(
  ticket: Ticket,
  contato: Contact,
  valorPedido: number | null,
  enviar: (corpo: string) => Promise<void>
): Promise<boolean> {
  const pix = await emitirPixDaVenda(ticket, contato, valorPedido);
  if (!pix) return false;
  try {
    await enviar(mensagemDoPix({ produto: produtoDaConversa(ticket.salesSource), valor: pix.valor, vencimento: pix.vencimento }));
    await enviar(pix.copiaECola);
    return true;
  } catch (err: any) {
    logger.error({ ticketId: ticket.id, err: err?.message }, "[val-pix] envio do Pix ao lead falhou");
    await avisarParaCobrarAMao(ticket, contato, `O Pix de ${reais(pix.valor)} foi emitido, mas não chegou ao lead.`);
    return false;
  }
}

// ── Venda paga (chamada pela Valora quando o Pix cai) ───────────────────────

export const LISTA_DE_VENDA_PAGA = "Site Contratado";

export function textoDaVendaPaga(dados: { nome?: string | null; numero?: string | null; valor: number; ticketId: number }): string {
  return [
    `💰 Site contratado: ${dados.nome || "Lead"} pagou ${reais(dados.valor)} (ticket ${dados.ticketId})`,
    `👤 ${dados.numero || "sem número"}`,
    `O card está em "${LISTA_DE_VENDA_PAGA}". A Val segue na conversa pedindo os materiais.`
  ].join("\n");
}

/**
 * O Pix da venda caiu: card em "Site Contratado" (criada no quadro do card se
 * faltar, com a Val ligada para pedir os materiais) + aviso ao Hélio no
 * WhatsApp e por e-mail. Devolve o que aconteceu com o card.
 */
export async function registrarVendaPaga(
  ticketId: number,
  valor: number,
  deps: {
    mover?: (ticket: Ticket) => Promise<string>;
    avisar?: typeof avisarNoProprioWhatsapp;
    cfgDaEmpresa?: (companyId: number) => Promise<SalesAiConfig | null>;
  } = {}
): Promise<{ ok: boolean; card?: string; avisado?: boolean; motivo?: string }> {
  const ticket = await Ticket.findByPk(ticketId, { include: [{ model: Contact, as: "contact" }] });
  if (!ticket) return { ok: false, motivo: "ticket não encontrado" };
  const contato = (ticket as any).contact as Contact | null;
  const mover =
    deps.mover ??
    (async (tk: Ticket) => {
      const { moverParaListaDoQuadro } = await import("./IndicacaoDaVal");
      return moverParaListaDoQuadro(tk, LISTA_DE_VENDA_PAGA, "#2E86C1", { manterBot: true });
    });
  const card = await mover(ticket);
  const cfg = deps.cfgDaEmpresa
    ? await deps.cfgDaEmpresa(ticket.companyId)
    : await SalesAiConfig.findOne({ where: { companyId: ticket.companyId } }).catch(() => null);
  const texto = textoDaVendaPaga({ nome: contato?.name, numero: contato?.number, valor, ticketId: ticket.id });
  const avisado = await (deps.avisar ?? avisarNoProprioWhatsapp)(
    ticket.companyId,
    texto,
    Array.isArray(cfg?.whatsappIds) ? cfg!.whatsappIds.map(Number) : []
  );
  const empresa = await Company.findByPk(ticket.companyId, { attributes: ["id", "externalId"] }).catch(() => null);
  if (empresa?.externalId) {
    const h = (cfg?.handoff || {}) as { email?: string | null };
    await notificarValoraPorEmail({
      tenantId: empresa.externalId,
      para: h.email || null,
      ticketId: ticket.id,
      contatoNome: contato?.name || "",
      contatoNumero: contato?.number || "",
      gatilho: `${NOME_DO_BOT_DE_VENDAS[produtoDaConversa(ticket.salesSource)]}: venda paga`,
      observacao: texto
    }).catch(err => logger.error({ ticketId, err: err?.message }, "[val-pix] e-mail da venda paga falhou"));
  }
  logger.info(`[val-pix] ticket ${ticket.id}: venda paga ${reais(valor)}, card ${card}, aviso ${avisado ? "enviado" : "não enviado"}`);
  return { ok: true, card, avisado };
}
