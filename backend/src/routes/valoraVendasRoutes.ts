import { Router } from "express";
import * as ValoraVendasController from "../controllers/ValoraVendasController";

/** Vendas da Val pagas na Valora. Segredo interno, ver o controller. */
const valoraVendasRoutes = Router();

valoraVendasRoutes.post("/valora-internal/vendas/venda-paga", ValoraVendasController.vendaPaga);

export default valoraVendasRoutes;
