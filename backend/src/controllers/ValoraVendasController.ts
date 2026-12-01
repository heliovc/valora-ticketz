import { Request, Response } from "express";
import { segredoConfere } from "./ValoraConteudoController";
import { registrarVendaPaga } from "../services/SalesAiServices/PixDaVal";
import { logger } from "../utils/logger";

/**
 * A Valora avisa que o Pix de uma venda da Val caiu (01/12/2026, Site
 * Profissional): card em "Site Contratado" + aviso ao Hélio. Mesmo segredo
 * interno das outras rotas `/valora-internal`; sem ele, 404.
 */
export const vendaPaga = async (req: Request, res: Response): Promise<Response> => {
  if (!segredoConfere(req)) return res.status(404).end();
  const ticketId = Number(req.body?.ticketId);
  const valor = Number(req.body?.valor);
  if (!Number.isInteger(ticketId) || ticketId <= 0 || !Number.isFinite(valor) || valor <= 0) {
    return res.status(400).json({ error: "ticketId e valor são obrigatórios." });
  }
  try {
    const r = await registrarVendaPaga(ticketId, valor);
    return res.status(r.ok ? 200 : 404).json(r);
  } catch (err: any) {
    logger.error({ ticketId, err: err?.message }, "[val-pix] venda paga falhou");
    return res.status(500).json({ error: "Não deu para registrar a venda agora." });
  }
};
