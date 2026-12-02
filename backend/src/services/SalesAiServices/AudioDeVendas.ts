import GetTicketWbot from "../../helpers/GetTicketWbot";
import Contact from "../../models/Contact";
import Message from "../../models/Message";
import Ticket from "../../models/Ticket";
import Whatsapp from "../../models/Whatsapp";
import { CHANNEL as CANAL_OFICIAL } from "../CloudApiServices/CloudApiChannel";
import { sendAudio } from "../CloudApiServices/CloudApiSendService";
import CreateMessageService from "../MessageServices/CreateMessageService";
import { logger } from "../../utils/logger";
import { getJidOf } from "../WbotServices/getJidOf";
import { verifyMediaMessage } from "../WbotServices/wbotMessageListener";
import { registrarEnvio } from "./SalesAiService";

/** Quem já pagou recebe "✅ Pagamento recebido" na conversa: não manda áudio de venda. */
const PAGAMENTO_RECEBIDO = "Pagamento recebido";

function mimetypeDo(url: string): string {
  return /\.ogg(\?|$)/i.test(url) ? "audio/ogg; codecs=opus" : "audio/mpeg";
}

/**
 * Já houve áudio da Val nesta conversa, ou o lead já pagou? Então não manda
 * (Hélio, 02/12/2026: o áudio é para quem se interessou e não pagou).
 */
export async function audioJaNaoCabe(ticketId: number): Promise<boolean> {
  const jaRecebeu = await Message.count({
    where: { ticketId, fromMe: true, mediaType: "audio", sentBy: "ai" } as any
  });
  if (jaRecebeu) return true;
  const nossas = await Message.findAll({
    where: { ticketId, fromMe: true } as any,
    attributes: ["body"],
    order: [["createdAt", "DESC"]],
    limit: 40
  });
  return nossas.some(m => String((m as any).body || "").includes(PAGAMENTO_RECEBIDO));
}

/**
 * Envia o áudio de oferta como 1º follow-up da Val Site. Oficial por link (a
 * Meta baixa) e QR pelo Baileys (MP3 vai como áudio comum; OGG/Opus, como nota
 * de voz). Falha nunca derruba a varredura: devolve false e o follow-up em
 * texto segue o caminho normal.
 */
export async function enviarAudioDoFollowUp(
  ticket: Ticket,
  contato: Contact,
  whatsapp: Whatsapp,
  url: string,
  oficial: boolean
): Promise<boolean> {
  try {
    if (oficial) {
      const { wamid } = await sendAudio(whatsapp, contato.number, url);
      await CreateMessageService({
        messageData: {
          id: wamid,
          ticketId: ticket.id,
          contactId: contato.id,
          body: "",
          fromMe: true,
          read: true,
          ack: 1,
          channel: CANAL_OFICIAL,
          sentBy: "ai",
          mediaType: "audio",
          mediaUrl: url
        } as any,
        companyId: ticket.companyId
      });
    } else {
      ticket.contact = contato;
      const wbot = await GetTicketWbot(ticket);
      const mimetype = mimetypeDo(url);
      const enviada = await wbot.sendMessage(getJidOf(ticket), {
        audio: { url },
        mimetype,
        ptt: mimetype.startsWith("audio/ogg")
      });
      registrarEnvio(enviada?.key?.id, "ai");
      await verifyMediaMessage(enviada, ticket, contato, {
        mediaInfo: { mediaUrl: url, mimetype, filename: mimetype.startsWith("audio/ogg") ? "oferta.ogg" : "oferta.mp3" }
      });
    }
    logger.info(`[val-follow-up] ticket ${ticket.id}: áudio de oferta enviado (${oficial ? "Oficial" : "QR"})`);
    return true;
  } catch (err: any) {
    logger.error({ err: err?.message, ticketId: ticket.id }, "[val-follow-up] áudio de oferta falhou; segue em texto");
    return false;
  }
}
