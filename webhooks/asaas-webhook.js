export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (request.method === "POST") {
      const expected = await env.EVENTS.get("auth_token");
      const got = request.headers.get("asaas-access-token");
      if (expected && got !== expected) return new Response(JSON.stringify({ ok: false, error: "unauthorized" }), { status: 401, headers: { "Content-Type": "application/json" } });
      let body = null;
      try { body = await request.json(); } catch { body = await request.text(); }
      const entry = { receivedAt: new Date().toISOString(), event: body && body.event ? body.event : null, payment: body && body.payment ? { id: body.payment.id, status: body.payment.status, value: body.payment.value, dueDate: body.payment.dueDate, billingType: body.payment.billingType, customer: body.payment.customer } : null, customer: body && body.customer ? { id: body.customer.id, name: body.customer.name || null, cpfCnpj: body.customer.cpfCnpj || null } : null, raw: body };
      let list = [];
      try { list = JSON.parse(await env.EVENTS.get("events") || "[]"); } catch {}
      list.unshift(entry);
      await env.EVENTS.put("events", JSON.stringify(list.slice(0, 100)));
      /* Tempo real: repassa o pagamento ao CRM, que insere/atualiza a
         cobrança no D1 em segundos (mesma regra do sync manual). */
      const pay = body && body.payment ? body.payment : null;
      if (pay && pay.id && env.WEBHOOK_SECRET && env.CRM && ctx && ctx.waitUntil) {
        ctx.waitUntil(env.CRM.fetch(new Request("https://crm/api/webhooks/asaas", {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-webhook-secret": env.WEBHOOK_SECRET },
          body: JSON.stringify({ event: body.event || null, payment: pay }),
        })).catch(() => {}));
      }
      /* Tempo real: repassa o cliente ao CRM, que cria/atualiza ou exclui
         (lógica) o registro no D1 em segundos — a aba Clientes passa a
         refletir o Asaas, inclusive exclusões. */
      const cust = body && body.customer ? body.customer : null;
      if (cust && cust.id && env.WEBHOOK_SECRET && env.CRM && ctx && ctx.waitUntil) {
        ctx.waitUntil(env.CRM.fetch(new Request("https://crm/api/webhooks/asaas", {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-webhook-secret": env.WEBHOOK_SECRET },
          body: JSON.stringify({ event: body.event || null, customer: cust }),
        })).catch(() => {}));
      }
      return new Response(JSON.stringify({ ok: true }), { headers: { "Content-Type": "application/json" } });
    }
    if (request.method === "GET") {
      let list = [];
      try { list = JSON.parse(await env.EVENTS.get("events") || "[]"); } catch {}
      const limit = Math.min(parseInt(url.searchParams.get("limit") || "20", 10) || 20, 100);
      return new Response(JSON.stringify({ ok: true, count: list.length, events: list.slice(0, limit) }, null, 2), { headers: { "Content-Type": "application/json" } });
    }
    return new Response("Method not allowed", { status: 405 });
  }
};
