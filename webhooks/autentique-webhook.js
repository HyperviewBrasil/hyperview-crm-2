export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (request.method === "POST") {
      const raw = await request.text();
      const secret = await env.EVENTS.get("hmac_secret");
      const sig = request.headers.get("x-autentique-signature");
      let verified = "disabled";
      if (secret) {
        let ok = false;
        if (sig) {
          const enc = new TextEncoder();
          const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
          const digest = await crypto.subtle.sign("HMAC", key, enc.encode(raw));
          const hex = Array.from(new Uint8Array(digest)).map(function (b) { return b.toString(16).padStart(2, "0"); }).join("");
          const candidates = [hex, "sha256=" + hex];
          for (const c of candidates) {
            if (c.length === sig.length) {
              let diff = 0;
              for (let i = 0; i < c.length; i++) diff |= c.charCodeAt(i) ^ sig.charCodeAt(i);
              if (diff === 0) ok = true;
            }
          }
        }
        verified = ok;
        if (!ok) return new Response(JSON.stringify({ ok: false, error: "unauthorized" }), { status: 401, headers: { "Content-Type": "application/json" } });
      }
      let body = null;
      try { body = JSON.parse(raw); } catch (e) { body = raw; }
      const entry = { receivedAt: new Date().toISOString(), verified: verified, event: body && body.event ? body.event : null, raw: body };
      let list = [];
      try { list = JSON.parse(await env.EVENTS.get("events") || "[]"); } catch (e) {}
      list.unshift(entry);
      await env.EVENTS.put("events", JSON.stringify(list.slice(0, 100)));
      /* Tempo real: repassa o evento ao CRM, que confere o documento na
         API da Autentique e atualiza o contrato no D1 em segundos. */
      const docId = body && body.event && body.event.data ? body.event.data.id : null;
      if (docId && env.WEBHOOK_SECRET && env.CRM && ctx && ctx.waitUntil) {
        ctx.waitUntil(env.CRM.fetch(new Request("https://crm/api/webhooks/autentique", {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-webhook-secret": env.WEBHOOK_SECRET },
          body: JSON.stringify({ document_id: docId, event_type: body.event.type || null }),
        })).catch(() => {}));
      }
      return new Response(JSON.stringify({ ok: true }), { headers: { "Content-Type": "application/json" } });
    }
    if (request.method === "GET") {
      let list = [];
      try { list = JSON.parse(await env.EVENTS.get("events") || "[]"); } catch (e) {}
      const limit = Math.min(parseInt(url.searchParams.get("limit") || "20", 10) || 20, 100);
      return new Response(JSON.stringify({ ok: true, count: list.length, events: list.slice(0, limit) }, null, 2), { headers: { "Content-Type": "application/json" } });
    }
    return new Response("Method not allowed", { status: 405 });
  }
};
