import { audioDoFollowUp, mesclarAjustesDeProdutos } from "../salesAiRules";

const produtos = {
  site_profissional: {
    audioUrl: "https://valorasolucoes.com/assets/audio/site-oferta-a.mp3",
    audioUrlOfertaB: "https://valorasolucoes.com/assets/audio/site-oferta-b.mp3"
  }
};

describe("audioDoFollowUp (Val Site, 02/12/2026)", () => {
  it("abertura normal recebe o áudio A", () => {
    expect(audioDoFollowUp(produtos, "site_profissional", "Olá! Fazemos o site em 24h, por um preço imbatível!")).toBe(
      produtos.site_profissional.audioUrl
    );
  });
  it("abertura da oferta B (R$ 199) recebe o áudio B", () => {
    expect(audioDoFollowUp(produtos, "site_profissional", "Seu site profissional de R$ 899 por R$ 199,00, apenas hoje!")).toBe(
      produtos.site_profissional.audioUrlOfertaB
    );
  });
  it("R$ 1990 não é a oferta B", () => {
    expect(audioDoFollowUp(produtos, "site_profissional", "por R$ 1990")).toBe(produtos.site_profissional.audioUrl);
  });
  it("outros produtos não têm áudio", () => {
    expect(audioDoFollowUp(produtos, "elo_eventos", "qualquer")).toBeNull();
  });
  it("sem URL https configurada, não há áudio", () => {
    expect(audioDoFollowUp({ site_profissional: { audioUrl: "http://x/a.mp3" } }, "site_profissional", "")).toBeNull();
    expect(audioDoFollowUp(null, "site_profissional", "")).toBeNull();
  });
  it("o painel aceita os dois áudios e recusa endereço sem https", () => {
    const r = mesclarAjustesDeProdutos({}, produtos) as any;
    expect(r.site_profissional.audioUrlOfertaB).toBe(produtos.site_profissional.audioUrlOfertaB);
    expect(() => mesclarAjustesDeProdutos({}, { site_profissional: { audioUrl: "http://x/a.mp3" } })).toThrow("https");
  });
});
