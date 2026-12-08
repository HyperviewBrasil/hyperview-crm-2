// Receptor de webhook da Evolution API (instância t4_SP, WhatsApp).
// https://evolution-webhook.hyperviewbrasil.workers.dev/
//
// A Evolution API não assina os webhooks por padrão, então o corpo é
// aceito como está. Guarda os últimos 100 eventos em KV (EVENTS/events)
// e lista tudo no GET. O GET também expõe a última mensagem recebida
// (MESSAGES_UPSERT de outra pessoa, não fromMe) de forma legível.
//
// Eventos configurados na instância: MESSAGES_UPSERT,
// CONNECTION_UPDATE, QRCODE_UPDATED.

function messageText(msg) {
  if (!msg) return null;
  if (typeof msg.conversation === "string") return msg.conversation;
  if (msg.extendedTextMessage && typeof msg.extendedTextMessage.text === "string") return msg.extendedTextMessage.text;
  if (msg.imageMessage && typeof msg.imageMessage.caption === "string") return msg.imageMessage.caption;
  if (msg.videoMessage && typeof msg.videoMessage.caption === "string") return msg.videoMessage.caption;
  if (msg.audioMessage) return "[áudio]";
  if (msg.stickerMessage) return "[figurinha]";
  if (msg.documentMessage) return "[documento]";
  if (msg.locationMessage) return "[localização]";
  if (msg.contactMessage) return "[contato]";
  return null;
}

function summarize(entry) {
  const body = entry.raw || {};
  const data = body.data || {};
  const key = data.key || {};
  const text = messageText(data.message);
  return {
    receivedAt: entry.receivedAt,
    event: entry.event,
    instance: entry.instance,
    fromMe: key.fromMe === true,
    remoteJid: key.remoteJid || null,
    sender: (key.remoteJid || "").replace("@s.whatsapp.net", "").replace("@lid", ""),
    pushName: data.pushName || null,
    messageType: data.messageType || null,
    text,
    messageTimestamp: data.messageTimestamp || null,
  };
}

export default {
  async fetch(request, env, ctx) {
    if (request.method === "POST") {
      let body = null;
      try { body = await request.json(); } catch { body = await request.text(); }
      const entry = {
        receivedAt: new Date().toISOString(),
        event: body && body.event ? body.event : null,
        instance: body && body.instance ? body.instance : null,
        summary: null,
        raw: body,
      };
      try { entry.summary = summarize(entry); } catch {}
      let list = [];
      try { list = JSON.parse(await env.EVENTS.get("events") || "[]"); } catch {}
      list.unshift(entry);
      await env.EVENTS.put("events", JSON.stringify(list.slice(0, 100)));
      return new Response(JSON.stringify({ ok: true }), { headers: { "Content-Type": "application/json" } });
    }
    if (request.method === "GET") {
      const url = new URL(request.url);
      let list = [];
      try { list = JSON.parse(await env.EVENTS.get("events") || "[]"); } catch {}
      const limit = Math.min(parseInt(url.searchParams.get("limit") || "20", 10) || 20, 100);
      const events = list.slice(0, limit);
      const latestIncoming = events
        .map((e) => e.summary)
        .filter((s) => s && s.event === "messages.upsert" && s.fromMe === false && s.text)
        .slice(0, 10);
      if (url.searchParams.get("format") === "html") {
        const rows = latestIncoming.map((s) =>
          `<li><b>${s.pushName || s.sender || "?"}</b> (${s.sender || "?"}) — ${s.receivedAt}<br>${(s.text || "").replace(/</g, "&lt;")}</li>`
        ).join("") || "<li>Nenhuma mensagem recebida ainda.</li>";
        const html = `<!DOCTYPE html><html lang="pt-BR"><head><meta charset="utf-8"><title>Evolution webhook — t4_SP</title></head><body><h1>Últimas mensagens recebidas (t4_SP)</h1><ul>${rows}</ul><p>Total de eventos guardados: ${list.length}</p></body></html>`;
        return new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8" } });
      }
      return new Response(JSON.stringify({ ok: true, count: list.length, latestIncoming, events }, null, 2), { headers: { "Content-Type": "application/json" } });
    }
    return new Response("Method not allowed", { status: 405 });
  }
};
