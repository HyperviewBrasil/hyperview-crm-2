// HyperCRM 2.0 — API Worker (Cloudflare Workers + D1 + KV)
// ============================================================
// Sintaxe ES module (export default { fetch }), OBRIGATÓRIA para o binding
// D1 (a API rejeita binding D1 em Worker service-worker). Deploy via PUT
// multipart da API do Cloudflare (metadata + módulo). Bindings chegam em
// `env` e são copiados para globalThis no fetch: D1 `DB`, KV `CRM_KV`.
// Vars/secrets (globais): ADMIN_TOKEN (var), AUTENTIQUE_API_KEY e
// ASAAS_API_KEY (secrets, configurados depois pelo coordenador).
//
// ESTE ARQUIVO É A LÓGICA (deploy/worker_src.js). O build
// (deploy/build.py) insere lib/pdf.js e lib/autentique.js nos marcadores
// abaixo e gera deploy/worker.js. NUNCA coloque segredos neste arquivo.
//
// Autenticação: Bearer stateless.
//   token = base64url(user) + "." + sha256hex(user + ":" + passwordHash)
//   passwordHash = settings `user_<nome>_password` (sha256 hex da senha).
//   Login valida a senha comparando o hash. Usuários: daniel, natan.
// Rotas /api/auth/login, /api/health, /admin/* e POST /upload NÃO exigem
// token (admin/upload usam x-admin-token / x-upload-token == ADMIN_TOKEN).
// Todas as demais /api/* exigem Bearer. GET / e demais paths não-API
// servem o frontend do KV (app/index.html, SPA fallback).

// __PDF_MODULE__
// __AUTENTIQUE_MODULE__

// ---------------------------------------------------------------- helpers
class HttpErr extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const nowIso = () => new Date().toISOString();
const enc = new TextEncoder();

async function sha256hex(str) {
  const buf = await crypto.subtle.digest("SHA-256", enc.encode(str));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function b64urlEncode(str) {
  const bin = [...enc.encode(str)].map((c) => String.fromCharCode(c)).join("");
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function b64urlDecode(s) {
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (s.length % 4)) % 4);
  const bin = atob(b64);
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
}

function b64ToBytes(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

function j(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
}

// CORS liberado só para a mesma origem (o frontend é servido por este
// Worker, então mesma origem basta; origens diferentes não recebem ACAO).
function corsHeaders(req, url) {
  const origin = req.headers.get("Origin") || "";
  try {
    if (origin && new URL(origin).host === url.host) {
      return {
        "Access-Control-Allow-Origin": origin,
        "Access-Control-Allow-Headers": "Authorization, Content-Type, x-admin-token, x-upload-token",
        "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
        Vary: "Origin",
      };
    }
  } catch (e) { /* origem inválida: sem CORS */ }
  return {};
}

function withCors(resp, req, url) {
  const h = new Headers(resp.headers);
  for (const [k, v] of Object.entries(corsHeaders(req, url))) h.set(k, v);
  return new Response(resp.body, { status: resp.status, headers: h });
}

async function bodyJson(req) {
  let text = "";
  try {
    text = await req.text();
  } catch (e) {
    throw new HttpErr(400, "Não foi possível ler o corpo da requisição");
  }
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch (e) {
    throw new HttpErr(400, "JSON inválido");
  }
}

// ---------------------------------------------------------------- D1
function qAll(sql, ...params) {
  return globalThis.DB.prepare(sql).bind(...params).all().then((r) => r.results || []);
}
function qOne(sql, ...params) {
  return globalThis.DB.prepare(sql).bind(...params).first();
}
function qRun(sql, ...params) {
  return globalThis.DB.prepare(sql).bind(...params).run();
}

async function getSetting(key) {
  const r = await qOne("SELECT value FROM settings WHERE key = ?", key);
  return r ? r.value : null;
}
async function getAllSettings() {
  const rows = await qAll("SELECT key, value FROM settings");
  const o = {};
  for (const r of rows) o[r.key] = r.value;
  return o;
}
// tax_value é um campo editável POR CONTRATO (coluna contracts.tax_value).
// Não há alíquota global: settings `tax_rate_suggestion` (default 6) é só
// uma sugestão que o frontend usa para pré-preencher o campo — o Worker
// NUNCA a aplica automaticamente em cálculo nenhum.

function parseMaybe(v) {
  if (typeof v === "string") {
    try { return JSON.parse(v); } catch (e) { return v; }
  }
  return v;
}
function normProposal(p) {
  if (!p) return null;
  return { ...p, items: parseMaybe(p.items) ?? [] };
}
function normContract(c) {
  if (!c) return null;
  return { ...c, items: parseMaybe(c.items) ?? [] };
}
function normInvoice(i) {
  if (!i) return null;
  return { ...i, installments: parseMaybe(i.installments) ?? [] };
}
function normSettlement(s, reimbursements) {
  if (!s) return null;
  return { ...s, contract_ids: parseMaybe(s.contract_ids) ?? [], reimbursements: reimbursements || [] };
}

// Próximo código PROP-AAAA-NNNN / CONT-AAAA-NNNN (maior existente + 1).
async function nextCode(table, prefix) {
  const year = new Date().getUTCFullYear();
  const p = prefix + "-" + year + "-";
  const row = await qOne(
    "SELECT code FROM " + table + " WHERE code LIKE ? ORDER BY code DESC LIMIT 1",
    p + "%"
  );
  let n = 0;
  if (row && row.code) {
    const m = /(\d+)$/.exec(row.code);
    if (m) n = parseInt(m[1], 10);
  }
  return p + String(n + 1).padStart(4, "0");
}

// Soma dos itens: item.total ?? item.value ?? daily_rate * days.
function itemsTotal(items) {
  if (!Array.isArray(items)) return 0;
  return items.reduce((s, it) => {
    const v = it.total ?? it.value ?? ((it.daily_rate ?? it.dailyRate ?? 0) * (it.days ?? it.quantity ?? 1));
    return s + (Number(v) || 0);
  }, 0);
}
function totalsFromBody(b) {
  const items = Array.isArray(b.items) ? b.items : parseMaybe(b.items) || [];
  return itemsTotal(items) + (Number(b.travel_costs) || 0) + (Number(b.production_costs) || 0) - (Number(b.discount) || 0);
}

// Monta SET a partir de allowlist; objetos/arrays viram JSON (colunas TEXT).
function buildSet(allow, b) {
  const sets = [], vals = [];
  for (const k of allow) {
    if (b[k] === undefined) continue;
    const v = b[k];
    sets.push(k + " = ?");
    vals.push(v !== null && typeof v === "object" ? JSON.stringify(v) : v);
  }
  return { sets, vals };
}

async function updateRow(table, id, allow, b, notFoundMsg) {
  const cur = await qOne("SELECT id FROM " + table + " WHERE id = ?", id);
  if (!cur) throw new HttpErr(404, notFoundMsg);
  const { sets, vals } = buildSet(allow, b);
  if (!sets.length) throw new HttpErr(400, "Nada para atualizar");
  await qRun("UPDATE " + table + " SET " + sets.join(", ") + " WHERE id = ?", ...vals, id);
  return qOne("SELECT * FROM " + table + " WHERE id = ?", id);
}

// ---------------------------------------------------------------- auth
const USERS = ["daniel", "natan"];

async function authUser(req) {
  const h = req.headers.get("Authorization") || "";
  const m = /^Bearer\s+(.+)$/.exec(h);
  if (!m) return null;
  const tok = m[1].trim();
  const dot = tok.indexOf(".");
  if (dot < 1) return null;
  let user;
  try {
    user = b64urlDecode(tok.slice(0, dot));
  } catch (e) {
    return null;
  }
  if (!USERS.includes(user)) return null;
  const hash = await getSetting("user_" + user + "_password");
  if (!hash) return null;
  const expect = await sha256hex(user + ":" + hash);
  return expect === tok.slice(dot + 1) ? user : null;
}

async function login(req) {
  const b = await bodyJson(req);
  const user = String(b.user || "").toLowerCase();
  if (!USERS.includes(user) || typeof b.password !== "string") {
    throw new HttpErr(401, "Usuário ou senha inválidos");
  }
  const stored = await getSetting("user_" + user + "_password");
  if (!stored) throw new HttpErr(401, "Usuário ou senha inválidos");
  if ((await sha256hex(b.password)) !== stored) {
    throw new HttpErr(401, "Usuário ou senha inválidos");
  }
  const token = b64urlEncode(user) + "." + (await sha256hex(user + ":" + stored));
  return { token, user };
}

function checkAdminToken(req, header) {
  const t = globalThis.ADMIN_TOKEN;
  if (!t) throw new HttpErr(503, "ADMIN_TOKEN não configurado no Worker");
  if (req.headers.get(header) !== t) throw new HttpErr(401, "Token inválido");
}

// ---------------------------------------------------------------- dashboard
async function dashboard() {
  // Imposto do Simples: soma do tax_value de cada contrato Concluído.
  // tax_value é custo interno da empresa, não entra no total do contrato.
  const taxRow = await qOne("SELECT COALESCE(SUM(tax_value),0) AS v FROM contracts WHERE status = 'Concluído'");
  const conc = await qOne("SELECT COALESCE(SUM(contract_value),0) AS v FROM contracts WHERE status = 'Concluído'");
  const recv = await qOne("SELECT COALESCE(SUM(value),0) AS v FROM payments WHERE status = 'RECEIVED'");
  const toRecv = await qOne("SELECT COALESCE(SUM(value),0) AS v FROM payments WHERE status IN ('PENDING','CONFIRMED','OVERDUE')");
  const open = await qOne("SELECT COUNT(*) AS c, COALESCE(SUM(total_value),0) AS v FROM proposals WHERE status = 'Enviado'");
  const cutoff = new Date(Date.now() - 365 * 24 * 3600 * 1000).toISOString().slice(0, 10);
  const monthly = await qAll(
    "SELECT substr(created_at,1,7) AS month, COALESCE(SUM(contract_value),0) AS value FROM contracts WHERE status = 'Concluído' AND substr(created_at,1,10) >= ? GROUP BY month ORDER BY month ASC",
    cutoff
  );
  const today = new Date().toISOString().slice(0, 10);
  const upcoming = await qAll(
    "SELECT p.code, p.start_date, p.event_location, p.total_value, p.items, COALESCE(c.nome_fantasia, c.razao_social) AS client FROM proposals p LEFT JOIN clients c ON c.id = p.client_id WHERE p.status IN ('Enviado','Aprovado') AND p.start_date >= ? ORDER BY p.start_date ASC LIMIT 10",
    today
  );
  return {
    concluded_value: conc.v,
    receivable_value: toRecv.v,
    received_value: recv.v,
    open_proposals_count: open.c,
    open_proposals_value: open.v,
    upcoming_events: upcoming.map((e) => ({
      code: e.code,
      client: e.client,
      city: e.event_location,
      start_date: e.start_date,
      products: (parseMaybe(e.items) || []).map((i) => i.product || i.name || i.description || "").filter(Boolean).join(", "),
      value: e.total_value,
    })),
    monthly: monthly.map((m) => ({ month: m.month, value: m.value })),
    taxes_estimate: taxRow.v,
  };
}

// ---------------------------------------------------------------- clients
// asaas_sync_status: 'synced' (tem asaas_customer_id válido) | 'pending'
// (criado local, Asaas falhou ou não configurado — tentar de novo depois) |
// 'not_synced' (nunca tentado / sem vínculo). asaas_sync_error guarda o
// último motivo da falha, para exibir no app.
const CLIENT_FIELDS = ["cnpj", "razao_social", "nome_fantasia", "contact_name", "whatsapp", "email", "address", "asaas_customer_id", "asaas_sync_status", "asaas_sync_error"];

async function listClients(req, params, url) {
  const s = url.searchParams.get("search");
  let sql = "SELECT * FROM clients WHERE deleted_at IS NULL";
  const args = [];
  if (s) {
    sql += " AND (razao_social LIKE ? OR nome_fantasia LIKE ? OR cnpj LIKE ? OR email LIKE ?)";
    const like = "%" + s + "%";
    args.push(like, like, like, like);
  }
  sql += " ORDER BY COALESCE(nome_fantasia, razao_social) ASC LIMIT 200";
  return qAll(sql, ...args);
}

async function createClient(req) {
  const b = await bodyJson(req);
  if (!b.razao_social && !b.nome_fantasia) throw new HttpErr(400, "Informe razao_social ou nome_fantasia");
  const id = crypto.randomUUID();
  const linkedId = (b.asaas_customer_id || "").trim() || null;
  try {
    await qRun(
      "INSERT INTO clients (id, cnpj, razao_social, nome_fantasia, contact_name, whatsapp, email, address, asaas_customer_id, asaas_sync_status, asaas_sync_error, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
      id, b.cnpj || null, b.razao_social || null, b.nome_fantasia || null, b.contact_name || null,
      b.whatsapp || null, b.email || null, b.address || null, linkedId,
      linkedId ? "synced" : "not_synced", null, nowIso()
    );
  } catch (e) {
    if (/UNIQUE/i.test(e.message || "")) throw new HttpErr(409, "CNPJ já cadastrado");
    throw e;
  }
  // Cadastro bidirecional: tenta criar o cliente no Asaas e gravar o id.
  // A falha NÃO trava o cadastro — o cliente fica 'pending' para tentar depois.
  let asaas = { status: linkedId ? "synced" : "not_synced", message: linkedId ? "ID do Asaas informado no cadastro." : "Sem vínculo com o Asaas." };
  if (!linkedId) {
    const row = await qOne("SELECT * FROM clients WHERE id = ?", id);
    const res = await asaasCreateOrFindCustomer(row);
    if (res.status === "synced") {
      await qRun("UPDATE clients SET asaas_customer_id = ?, asaas_sync_status = 'synced', asaas_sync_error = NULL WHERE id = ?", res.id, id);
      asaas = { status: "synced", id: res.id, message: res.created ? "Cliente criado no Asaas." : "Cliente já existia no Asaas — vinculado." };
    } else if (res.status === "not_configured") {
      await qRun("UPDATE clients SET asaas_sync_status = 'pending', asaas_sync_error = ? WHERE id = ?", res.message, id);
      asaas = { status: "pending", message: "Asaas não configurado — cliente salvo só no CRM. Sincronize depois." };
    } else {
      await qRun("UPDATE clients SET asaas_sync_status = 'pending', asaas_sync_error = ? WHERE id = ?", res.message, id);
      asaas = { status: "pending", message: "Não foi possível criar no Asaas: " + res.message };
    }
  }
  const out = await qOne("SELECT * FROM clients WHERE id = ?", id);
  return j({ ...out, asaas }, 201);
}

async function getClient(req, params) {
  const c = await qOne("SELECT * FROM clients WHERE id = ?", params.id);
  if (!c) throw new HttpErr(404, "Cliente não encontrado");
  return c;
}

async function updateClient(req, params) {
  const b = await bodyJson(req);
  // ID do Asaas informado manualmente = vínculo confirmado.
  if ((b.asaas_customer_id || "").trim()) {
    b.asaas_sync_status = "synced";
    b.asaas_sync_error = null;
  }
  try {
    return await updateRow("clients", params.id, CLIENT_FIELDS, b, "Cliente não encontrado");
  } catch (e) {
    if (/UNIQUE/i.test(e.message || "")) throw new HttpErr(409, "CNPJ já cadastrado");
    throw e;
  }
}

async function deleteClient(req, params) {
  const c = await qOne("SELECT id FROM clients WHERE id = ?", params.id);
  if (!c) throw new HttpErr(404, "Cliente não encontrado");
  const n = await qOne("SELECT COUNT(*) AS c FROM proposals WHERE client_id = ?", params.id);
  if (n.c > 0) throw new HttpErr(400, "Cliente possui propostas e não pode ser excluído");
  await qRun("DELETE FROM clients WHERE id = ?", params.id);
  return { ok: true, deleted: params.id };
}

// Sincroniza UM cliente com o Asaas (reaproveita a criação/vínculo por CNPJ).
// Usado pelo botão "Sincronizar agora" na ficha do cliente.
async function syncClientAsaas(req, params) {
  const c = await qOne("SELECT * FROM clients WHERE id = ?", params.id);
  if (!c) throw new HttpErr(404, "Cliente não encontrado");
  if (!globalThis.ASAAS_API_KEY) throw new HttpErr(503, "Asaas não configurado — configure o secret ASAAS_API_KEY");
  // Já vinculado: confere se o cliente existe no Asaas.
  if (c.asaas_customer_id) {
    try {
      const found = await asaasFetch("/customers/" + encodeURIComponent(c.asaas_customer_id));
      if (found && found.id) {
        await qRun("UPDATE clients SET asaas_sync_status = 'synced', asaas_sync_error = NULL WHERE id = ?", c.id);
        const out = await qOne("SELECT * FROM clients WHERE id = ?", c.id);
        return { ...out, asaas: { status: "synced", id: found.id, message: "Cliente confirmado no Asaas." } };
      }
    } catch (e) { /* id inválido no Asaas → tenta criar/vincular de novo abaixo */ }
  }
  const res = await asaasCreateOrFindCustomer(c);
  if (res.status === "synced") {
    await qRun("UPDATE clients SET asaas_customer_id = ?, asaas_sync_status = 'synced', asaas_sync_error = NULL WHERE id = ?", res.id, c.id);
    const out = await qOne("SELECT * FROM clients WHERE id = ?", c.id);
    return { ...out, asaas: { status: "synced", id: res.id, message: res.created ? "Cliente criado no Asaas." : "Cliente já existia no Asaas — vinculado." } };
  }
  await qRun("UPDATE clients SET asaas_sync_status = 'pending', asaas_sync_error = ? WHERE id = ?", res.message, c.id);
  const out = await qOne("SELECT * FROM clients WHERE id = ?", c.id);
  return { ...out, asaas: { status: "pending", message: "Não foi possível sincronizar: " + (res.message || "") } };
}

// ---------------------------------------------------------------- CNPJ lookup (Receita Federal via BrasilAPI)
function validCnpjDigits(c) {
  if (!/^\d{14}$/.test(c) || /^(\d)\1+$/.test(c)) return false;
  const calc = (base, weights) => {
    let sum = 0;
    for (let i = 0; i < base.length; i++) sum += Number(base[i]) * weights[i];
    const r = sum % 11;
    return r < 2 ? 0 : 11 - r;
  };
  const d1 = calc(c.slice(0, 12), [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]);
  const d2 = calc(c.slice(0, 12) + d1, [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]);
  return d1 === Number(c[12]) && d2 === Number(c[13]);
}

async function lookupCnpj(req, params) {
  const digits = String(params.cnpj || "").replace(/\D/g, "");
  if (!validCnpjDigits(digits)) throw new HttpErr(400, "CNPJ inválido");
  let r;
  try {
    r = await fetch("https://brasilapi.com.br/api/cnpj/v1/" + digits, {
      headers: { Accept: "application/json", "User-Agent": "HyperCRM/2.0 (Hyperview)" },
    });
  } catch (e) {
    throw new HttpErr(502, "Não foi possível consultar a Receita Federal agora");
  }
  if (r.status === 404) throw new HttpErr(404, "CNPJ não encontrado na Receita Federal");
  if (!r.ok) throw new HttpErr(502, "Receita Federal indisponível (HTTP " + r.status + ")");
  const d = await r.json();
  const addrParts = [d.logradouro, d.numero ? "nº " + d.numero : "", d.complemento, d.bairro, d.municipio ? d.municipio + (d.uf ? "/" + d.uf : "") : "", d.cep ? "CEP " + d.cep : ""].filter(Boolean);
  return {
    cnpj: digits,
    razao_social: d.razao_social || "",
    nome_fantasia: d.nome_fantasia || "",
    address: addrParts.join(", "),
    whatsapp: d.ddd_telefone_1 || "",
    email: d.email || "",
    situacao: d.descricao_situacao_cadastral || "",
    cnae: d.cnae_fiscal_descricao || "",
    municipio: d.municipio || "",
    uf: d.uf || "",
    cep: d.cep || "",
  };
}

// ---------------------------------------------------------------- proposals
const PROPOSAL_FIELDS = ["client_id", "items", "travel_costs", "production_costs", "discount", "total_value", "status", "start_date", "end_date", "event_location", "event_description", "valid_until"];

async function listProposals(req, params, url) {
  const status = url.searchParams.get("status");
  const s = url.searchParams.get("search");
  let sql = "SELECT p.*, COALESCE(c.nome_fantasia, c.razao_social) AS client_name FROM proposals p LEFT JOIN clients c ON c.id = p.client_id";
  const conds = [], args = [];
  if (status) { conds.push("p.status = ?"); args.push(status); }
  if (s) {
    conds.push("(p.code LIKE ? OR p.event_location LIKE ? OR p.event_description LIKE ? OR c.razao_social LIKE ? OR c.nome_fantasia LIKE ?)");
    const like = "%" + s + "%";
    args.push(like, like, like, like, like);
  }
  if (conds.length) sql += " WHERE " + conds.join(" AND ");
  sql += " ORDER BY p.created_at DESC LIMIT 200";
  const rows = await qAll(sql, ...args);
  return rows.map((r) => ({ ...normProposal(r), client_name: r.client_name }));
}

async function createProposal(req) {
  const b = await bodyJson(req);
  if (b.client_id) {
    const cl = await qOne("SELECT id FROM clients WHERE id = ?", b.client_id);
    if (!cl) throw new HttpErr(400, "client_id não encontrado");
  }
  const id = crypto.randomUUID();
  const code = await nextCode("proposals", "PROP");
  const total = b.total_value !== undefined && b.total_value !== null ? Number(b.total_value) : totalsFromBody(b);
  await ensurePublicTokenCol();
  await qRun(
    "INSERT INTO proposals (id, code, client_id, items, travel_costs, production_costs, discount, total_value, status, start_date, end_date, event_location, event_description, valid_until, public_token, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
    id, code, b.client_id || null, JSON.stringify(Array.isArray(b.items) ? b.items : parseMaybe(b.items) || []),
    Number(b.travel_costs) || 0, Number(b.production_costs) || 0, Number(b.discount) || 0, total,
    b.status || "Enviado", b.start_date || null, b.end_date || null, b.event_location || null,
    b.event_description || null, b.valid_until || null, newPublicToken(), nowIso()
  );
  return j(normProposal(await qOne("SELECT * FROM proposals WHERE id = ?", id)), 201);
}

async function getProposal(req, params) {
  const p = await qOne("SELECT * FROM proposals WHERE id = ?", params.id);
  if (!p) throw new HttpErr(404, "Proposta não encontrada");
  const out = normProposal(p);
  if (p.client_id) out.client = await qOne("SELECT * FROM clients WHERE id = ?", p.client_id);
  return out;
}

async function updateProposal(req, params) {
  const b = await bodyJson(req);
  const row = await updateRow("proposals", params.id, PROPOSAL_FIELDS, b, "Proposta não encontrada");
  return normProposal(row);
}

async function deleteProposal(req, params) {
  const p = await qOne("SELECT id FROM proposals WHERE id = ?", params.id);
  if (!p) throw new HttpErr(404, "Proposta não encontrada");
  await qRun("UPDATE proposals SET status = 'Arquivado' WHERE id = ?", params.id);
  return { ok: true, id: params.id, status: "Arquivado" };
}

async function loadProposalBundle(id) {
  const p = await qOne("SELECT * FROM proposals WHERE id = ?", id);
  if (!p) throw new HttpErr(404, "Proposta não encontrada");
  const cl = p.client_id ? await qOne("SELECT * FROM clients WHERE id = ?", p.client_id) : null;
  const settings = await getAllSettings();
  return { proposal: normProposal(p), client: cl, settings };
}

async function proposalPdfBytes(id) {
  const { proposal, client, settings } = await loadProposalBundle(id);
  let techImg = null;
  try {
    const buf = await globalThis.CRM_KV.get("app/desenho-tecnico-hypertalk.jpg", "arrayBuffer");
    if (buf) techImg = new Uint8Array(buf);
  } catch (e) { /* sem imagem no KV: o anexo usa o desenho vetorial */ }
  return { proposal, client, settings, bytes: generateProposalPDF(proposal, client, settings, techImg) };
}

async function proposalPdf(req, params) {
  const { proposal, bytes } = await proposalPdfBytes(params.id);
  return new Response(bytes, {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": 'inline; filename="' + (proposal.code || "proposta") + '.pdf"',
      "Cache-Control": "no-store",
    },
  });
}

/* Base64 de bytes (btoa só aceita string binária; fatia em blocos para
 * não estourar a pilha com PDFs de centenas de KB). */
function b64encode(bytes) {
  let s = "";
  for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
  return btoa(s);
}
function fmtBRL(v) { return "R$ " + (Number(v) || 0).toFixed(2).replace(".", ",").replace(/\B(?=(\d{3})+(?!\d))/g, "."); }
function fmtDateBR(d) { if (!d) return "—"; const x = new Date(String(d).slice(0, 10) + "T12:00:00"); return isNaN(x) ? String(d) : x.toLocaleDateString("pt-BR"); }
function num(v) { const n = Number(v); return Number.isFinite(n) ? n : 0; }

/* Envio da proposta por e-mail com o PDF anexo, via Cloudflare Email
 * Sending (binding send_email "SEB", API estruturada — sem importar
 * "cloudflare:email"). Exige na conta: Workers Paid (envio a
 * destinatários arbitrários), binding SEB no Worker e domínio remetente
 * onboardado no Email Sending (DNS cf-bounce). Sem o binding, 503 claro.
 * Remetente: settings email_from, ou contato@hyperview.com.br. */
async function sendProposalEmail(req, params) {
  const b = await bodyJson(req);
  const to = String(b.to || "").trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) throw new HttpErr(400, "Informe um e-mail válido para o destinatário");
  const seb = globalThis.SEB;
  if (!seb || typeof seb.send !== "function") throw new HttpErr(503, "Envio de e-mail não configurado — adicione o binding send_email (SEB) ao Worker e ative o Email Sending na conta Cloudflare");
  const { proposal, client, settings, bytes } = await proposalPdfBytes(params.id);
  const days = Math.max(1, Math.round((new Date((proposal.end_date || proposal.start_date) + "T12:00:00") - new Date((proposal.start_date || proposal.end_date) + "T12:00:00")) / 864e5) + 1 || 1);
  const half = Math.round((num(proposal.total_value) / 2) * 100) / 100;
  const from = (settings && settings.email_from) || "contato@hyperview.com.br";
  const subject = String(b.subject || ("Proposta Comercial " + (proposal.code || "") + " — Hyperview Marketing e Eventos")).slice(0, 200);
  const msg = String(b.message || "").trim();
  const text = (msg ? msg + "\n\n" : "") + "Proposta Comercial " + (proposal.code || "") + " — Hyperview Marketing e Eventos\n"
    + "Cliente: " + (proposal.client_name || (client && (client.nome_fantasia || client.razao_social)) || "—") + "\n"
    + "Evento: " + (proposal.event_location || "—") + " — " + fmtDateBR(proposal.start_date) + " a " + fmtDateBR(proposal.end_date) + " (" + days + " diária(s))\n"
    + "Total: " + fmtBRL(proposal.total_value) + " — 50% na reserva (" + fmtBRL(half) + ") + 50% até o dia anterior à montagem.\n"
    + "Validade: " + fmtDateBR(proposal.valid_until) + "\n\nHyperview Marketing e Eventos — contato@hyperview.com.br — (21) 98729-6134";
  const res = await seb.send({
    from: { name: "Hyperview Marketing e Eventos", email: from },
    to, subject, text,
    attachments: [{ content: b64encode(bytes), filename: (proposal.code || "proposta") + ".pdf", type: "application/pdf", disposition: "attachment" }],
  });
  return { ok: true, message_id: (res && (res.messageId || res.message_id)) || null };
}

/* ------------------------- link público da proposta -------------------------
 * Token aleatório por proposta (coluna proposals.public_token; a coluna
 * entra no schema.sql e, para o banco já existente, o Worker faz a
 * migração preguiçosa: ALTER tolerante a "duplicate column", uma vez por
 * isolado). Rotas públicas GET /p/:token (página) e GET /p/:token/pdf
 * (PDF) — sem auth; token desconhecido ou proposta Arquivada → 404.
 * Este é o ÚNICO link compartilhável da proposta: a rota autenticada
 * /api/proposals/:id/pdf exige header Authorization Bearer, que o
 * navegador não envia ao abrir um link. */
function newPublicToken() {
  var b = new Uint8Array(16);
  crypto.getRandomValues(b);
  var s = "";
  for (var i = 0; i < b.length; i++) s += b[i].toString(16).padStart(2, "0");
  return s;
}

let publicTokenColOk = false;
async function ensurePublicTokenCol() {
  if (publicTokenColOk) return;
  try { await qRun("ALTER TABLE proposals ADD COLUMN public_token TEXT"); } catch (e) { /* coluna já existe */ }
  publicTokenColOk = true;
}

async function ensureProposalToken(p) {
  await ensurePublicTokenCol();
  if (p && !p.public_token) {
    var t = newPublicToken();
    await qRun("UPDATE proposals SET public_token = ? WHERE id = ? AND (public_token IS NULL OR public_token = '')", t, p.id);
    var fresh = await qOne("SELECT public_token FROM proposals WHERE id = ?", p.id);
    p.public_token = (fresh && fresh.public_token) || t;
  }
  return p;
}

function escHtml(s) {
  return String(s === undefined || s === null ? "" : s)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

async function loadPublicProposal(token) {
  await ensurePublicTokenCol();
  var p = await qOne("SELECT * FROM proposals WHERE public_token = ?", token);
  if (!p || p.status === "Arquivado") throw new HttpErr(404, "Proposta não encontrada");
  var cl = p.client_id ? await qOne("SELECT * FROM clients WHERE id = ?", p.client_id) : null;
  var settings = await getAllSettings();
  return { proposal: normProposal(p), client: cl, settings: settings };
}

/* Especificações técnicas e observações do anexo da proposta — MESMO
 * conteúdo da lista tabelada de hvProposalTechAnnex (lib/pdf.js). Se
 * mudar aqui, mude lá também: página pública e PDF precisam ser iguais. */
var HV_TECH_SPECS = [
  ["Quantidade", "2 ventiladores holográficos"],
  ["Diâmetro do ventilador", "Ø 100 cm"],
  ["Hélice", "4 hastes com LEDs"],
  ["Área útil de projeção", "179 cm (altura) × 80 cm (largura)"],
  ["Suporte", "Alumínio, 140 cm de altura"],
  ["Base", "Em cruz, 60 cm × 60 cm, nivelada e estável"],
  ["Área livre (padrão)", "6 unifilas formando um hexágono; Ø interno ~160 cm e Ø externo ~185 cm"],
  ["Com parede ao fundo", "4 unifilas (frontal e laterais); largura da área de isolamento ~160 cm"],
  ["Consumo do projetor", "200W — 127V ou 220V (bivolt)"],
  ["Alimentação elétrica", "Tomada a no máximo 1 metro do centro do projetor"],
  ["Isolamento", "Unifilas por conta do contratante (cliente) — a Hyperview não fornece as unifilas"]
];
var HV_TECH_OBS = [
  "As unifilas são fornecidas e instaladas pelo contratante (cliente) — a Hyperview não fornece as unifilas. Utilize 6 unifilas para instalação em área livre (formato hexagonal).",
  "Utilize 4 unifilas quando houver parede no fundo, também por conta do contratante.",
  "O projetor consome 200W e deve ser ligado em tomada de 127V ou 220V (bivolt).",
  "Mantenha a tomada de alimentação a no máximo 1 metro do centro do projetor.",
  "Respeite a área útil de projeção de 179 cm (altura) × 80 cm (largura).",
  "A base em cruz deve estar nivelada e estável.",
  "O suporte possui 140 cm de altura.",
  "Recomenda-se sinalização de segurança da área de isolamento, conforme as normas do local do evento."
];

async function publicProposalPage(req, params, url) {
  var b = await loadPublicProposal(params.token);
  var m = hvBuildProposalModel(b.proposal, b.client, b.settings);
  var p = b.proposal;
  /* Itens — mesmo modelo do PDF (name/qty/daily/total). A versão anterior
   * da página usava it.product/it.quantity/it.daily_rate (campos que não
   * existem no modelo) e renderizava "undefined" na tabela. */
  var rows = "";
  for (var i = 0; i < m.items.length; i++) {
    var it = m.items[i];
    rows += "<tr><td>" + escHtml(it.name) + "</td><td class=\"c\">" + it.qty + "</td><td class=\"r\">" + fmtBRL(it.daily) + "</td><td class=\"r\">" + fmtBRL(it.total) + "</td></tr>";
  }
  var itemsHtml = m.items.length
    ? "<div class=\"tblwrap\"><table><thead><tr><th>Descrição do Item</th><th class=\"c\">Qtd.</th><th class=\"r\">Valor Unit. (diária)</th><th class=\"r\">Subtotal (diária)</th></tr></thead><tbody>" + rows + "</tbody></table></div>"
    : "<p>Conforme descrição do evento.</p>";
  /* Resumo — mesmos rótulos e valores do PDF. */
  var summary = "<div class=\"srow\"><span>Subtotal Itens (" + m.days + " diárias)</span><b>" + fmtBRL(m.dailySubtotal) + "</b></div>";
  if (num(m.displacement) > 0) summary += "<div class=\"srow\"><span>Deslocamento técnico</span><b>" + fmtBRL(m.displacement) + "</b></div>";
  if (num(m.production) > 0) summary += "<div class=\"srow\"><span>Produção</span><b>" + fmtBRL(m.production) + "</b></div>";
  if (num(m.discount) > 0) summary += "<div class=\"srow\"><span>Desconto</span><b class=\"green\">- " + fmtBRL(m.discount) + "</b></div>";
  summary += "<div class=\"srow total\"><span>VALOR TOTAL</span><b>" + fmtBRL(m.total) + "</b></div>";
  var payTxt = "Pagamento: 50% do valor total (" + fmtBRL(m.parcel1) +
    ") a título de sinal para reserva da data, e os 50% restantes (" + fmtBRL(m.parcel2) +
    ") até o dia anterior à montagem do evento (" + hvFmtDate(m.secondDue) + ").";
  var validity = m.validUntil
    ? "Esta proposta é válida até <b>" + escHtml(m.validUntil) + "</b>."
    : (m.validDays !== null && m.validDays !== undefined
      ? "Esta proposta é válida por " + m.validDays + " dias a partir da emissão."
      : "Validade: a combinar com a Hyperview.");
  /* Desenho técnico: o JPEG do KV é servido pela rota pública
   * /public/desenho-tecnico-hypertalk.jpg; sem a imagem no KV, a página
   * mostra só uma nota (não quebra). */
  var hasImg = false;
  try { var imgBuf = await globalThis.CRM_KV.get("app/desenho-tecnico-hypertalk.jpg", "arrayBuffer"); hasImg = !!imgBuf; } catch (e) { hasImg = false; }
  var annex = hasImg
    ? "<figure><img src=\"/public/desenho-tecnico-hypertalk.jpg\" alt=\"Desenho técnico de montagem — Hypertalk\"><figcaption>Desenho técnico de montagem — Hypertalk (2 ventiladores, Ø 100 cm).</figcaption></figure>"
    : "<p class=\"muted\">Desenho técnico de instalação disponível no PDF da proposta.</p>";
  var specRows = "";
  for (var s = 0; s < HV_TECH_SPECS.length; s++)
    specRows += "<tr><td><b>" + escHtml(HV_TECH_SPECS[s][0]) + "</b></td><td>" + escHtml(HV_TECH_SPECS[s][1]) + "</td></tr>";
  var obsLis = "";
  for (var o = 0; o < HV_TECH_OBS.length; o++) obsLis += "<li>" + escHtml(HV_TECH_OBS[o]) + "</li>";
  var pdfUrl = url.origin + "/p/" + escHtml(params.token) + "/pdf";
  /* Compartilhar (menu da página pública): WhatsApp (wa.me, sem número —
   * o usuário escolhe o contato) e E-mail (mailto:, abre o app de e-mail
   * do cliente — NÃO há envio pelo servidor na página pública, para não
   * virar vetor de abuso). Texto pronto com o resumo 50/50 + link público. */
  var pageUrl = url.origin + "/p/" + params.token;
  var shareText = "Proposta Comercial " + m.propCode + " — Hyperview\nCliente: " + m.client.name + "\nEvento: " + m.venue + " — " + hvFmtDate(m.startDate) + " a " + hvFmtDate(m.endDate) + "\nTotal: " + fmtBRL(m.total) + " (50% na reserva: " + fmtBRL(m.parcel1) + ")\nValidade: " + (m.validUntil || "a combinar") + "\nVer proposta: " + pageUrl;
  var waUrl = "https://wa.me/?text=" + encodeURIComponent(shareText);
  var mailUrl = "mailto:?subject=" + encodeURIComponent("Proposta Comercial " + m.propCode + " — Hyperview") + "&body=" + encodeURIComponent(shareText);
  var isApproved = p.status === "Aprovado";
  var html = "<!DOCTYPE html><html lang=\"pt-BR\"><head><meta charset=\"utf-8\">"
    + "<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">"
    + "<link rel=\"preconnect\" href=\"https://fonts.googleapis.com\">"
    + "<link href=\"https://fonts.googleapis.com/css2?family=Zen+Dots&display=swap\" rel=\"stylesheet\">"
    + "<title>Proposta " + escHtml(m.propCode) + " — Hyperview</title>"
    + "<style>body{margin:0;font-family:system-ui,-apple-system,Segoe UI,Roboto,Arial,sans-serif;color:#1f2937;background:#e5e7eb}"
    + ".page{max-width:700px;margin:0 auto;padding:20px 16px 48px;background:#fff;min-height:100vh}"
    + ".btn{display:block;background:#17233f;color:#fff;text-decoration:none;font-weight:700;font-size:15px;padding:13px 22px;border-radius:8px;text-align:center;margin:16px 0}"
    + ".head-row{display:flex;justify-content:space-between;align-items:flex-start;gap:12px;flex-wrap:wrap}"
    + ".logo{font-family:\"Zen Dots\",sans-serif;font-size:26px;color:#17233f;letter-spacing:.02em}"
    + ".logo-sub{font-size:10px;letter-spacing:3px;color:#6b7280;font-weight:700;margin-top:2px}"
    + ".head-right{text-align:right}"
    + ".doc-title{font-weight:800;font-size:15px;color:#17233f}"
    + ".doc-meta{font-size:12px;margin-top:4px}"
    + ".rule{border:0;border-top:2px solid #17233f;margin:12px 0 8px}"
    + ".co-line{display:flex;justify-content:space-between;gap:12px;flex-wrap:wrap;font-size:12px}"
    + ".co-line.muted{color:#6b7280;margin-top:2px}"
    + ".client-card{background:#f4f4f5;border:1px solid #d4d4d8;border-radius:2px;padding:10px;margin-top:16px}"
    + ".card-head{display:flex;justify-content:space-between;gap:8px;font-weight:800;font-size:13px;color:#0d0d0d;margin-bottom:8px}"
    + ".card-head span:last-child{font-size:11px;color:#6b7280;letter-spacing:.5px}"
    + ".cell{background:#fff;border:1px solid #e3e3e8;padding:8px 11px;margin-bottom:8px}"
    + ".cell label{display:block;font-size:10px;font-weight:700;color:#6b7280;letter-spacing:.5px;margin-bottom:3px}"
    + ".cell .name{font-weight:800;font-size:15px;text-transform:uppercase}"
    + ".cell .val{font-size:14px}"
    + ".cells-2{display:grid;grid-template-columns:1fr 1fr;gap:8px}"
    + "@media (max-width:480px){.cells-2{grid-template-columns:1fr}}"
    + "h2.sec{background:#f4f4f5;border:1px solid #e3e3e8;padding:8px 10px;font-size:13px;font-weight:800;color:#0d0d0d;margin:22px 0 10px;letter-spacing:.3px}"
    + ".project-box{background:#fafafa;border:1px solid #e3e3e8;padding:12px 16px}"
    + ".project-box p{font-size:14px;line-height:1.55;margin:6px 0}"
    + ".inner-rule{border:0;border-top:1px solid #e3e3e8;margin:10px 0}"
    + ".tblwrap{overflow-x:auto}"
    + "table{width:100%;border-collapse:collapse;font-size:13px}"
    + "th{text-align:left;font-size:11px;letter-spacing:1px;text-transform:uppercase;color:#6b7280;border-bottom:1px solid #d1d5db;padding:6px 4px;white-space:nowrap}"
    + "td{border-bottom:1px solid #e5e7eb;padding:8px 4px;vertical-align:top}"
    + "tbody tr:nth-child(even){background:#f9fafb}"
    + ".c{text-align:center}.r{text-align:right}.muted{color:#6b7280}.green{color:#14803d}"
    + ".summary{margin-top:10px}"
    + "@media (min-width:560px){.summary{margin-left:8%}}"
    + ".srow{display:flex;justify-content:space-between;gap:12px;font-size:14px;padding:6px 10px;border-bottom:1px solid #e5e7eb}"
    + ".srow.total{background:#f4f4f5;border-top:1.5px solid #17233f;border-bottom:0;font-size:16px;font-weight:800;color:#17233f;padding:10px}"
    + ".pay-box{background:#f4f4f5;border:1px solid #e3e3e8;padding:12px 16px 14px;margin-top:18px}"
    + ".titlebar{background:#fff;border:1px solid #e3e3e8;padding:8px 10px;font-size:13px;font-weight:800;color:#0d0d0d;margin-bottom:10px}"
    + ".pay-box p{font-size:14px;line-height:1.55;margin:6px 0}"
    + ".obs{font-size:13px;margin:14px 0 4px}"
    + ".validity{font-size:13px}"
    + ".contact-line{font-size:13px;color:#6b7280}"
    + "figure{margin:10px 0}"
    + "figure img{display:block;max-width:100%;height:auto;margin:0 auto}"
    + "figcaption{text-align:center;font-size:12px;color:#6b7280;margin-top:8px}"
    + ".specs td:first-child{width:30%}"
    + ".obs-box{background:#f4f4f5;border:1px solid #e3e3e8;padding:12px 16px 14px;margin-top:14px}"
    + ".obs-box ul{margin:6px 0 0;padding-left:18px}"
    + ".obs-box li{font-size:14px;line-height:1.55;margin-bottom:6px}"
    + "footer{margin-top:32px;border-top:1px solid #e5e7eb;padding-top:12px;font-size:12px;color:#6b7280;text-align:center}"
    + ".actions{display:flex;gap:8px;flex-wrap:wrap;margin:16px 0}"
    + ".actions .btn{flex:1;margin:0;min-width:120px}"
    + ".actions button{flex:1;font-weight:700;font-size:15px;padding:13px 12px;border-radius:8px;cursor:pointer}"
    + ".btn-share{min-width:110px;background:#fff;color:#17233f;border:1.5px solid #17233f}"
    + ".btn-approve{min-width:140px;background:#14803d;color:#fff;border:0}"
    + ".btn-approve.approved{background:#e5e7eb;color:#14803d;cursor:default}"
    + ".actions-wrap{position:relative}"
    + ".share-menu{display:none;position:absolute;top:calc(100% + 6px);right:0;min-width:220px;background:#fff;border:1px solid #e3e3e8;border-radius:10px;box-shadow:0 8px 24px rgba(0,0,0,.18);padding:6px;z-index:20}"
    + ".share-menu.open{display:block}"
    + ".share-opt{display:block;width:100%;box-sizing:border-box;text-align:left;background:none;border:0;color:#1f2937;text-decoration:none;font-size:15px;font-weight:600;padding:12px 14px;border-radius:8px;cursor:pointer}"
    + ".share-opt:hover{background:#f4f4f5}"
    + ".approve-msg{margin:10px 0 0;padding:10px 12px;border-radius:8px;font-size:14px}"
    + ".approve-msg.ok{background:#e8f7ee;color:#0d5c28}"
    + ".approve-msg.err{background:#fdecec;color:#991b1b}"
    + "@media (max-width:560px){.share-menu{position:fixed;left:0;right:0;bottom:0;top:auto;min-width:0;border-radius:14px 14px 0 0;padding:10px 10px calc(10px + env(safe-area-inset-bottom));box-shadow:0 -8px 24px rgba(0,0,0,.2)}}"
    + "</style></head><body><div class=\"page\">"
    + "<div class=\"actions-wrap\"><div class=\"actions\">"
    + "<a class=\"btn\" href=\"" + pdfUrl + "\">Baixar PDF da proposta</a>"
    + "<button type=\"button\" class=\"btn-share\" id=\"shareBtn\">Compartilhar</button>"
    + (isApproved
      ? "<button type=\"button\" class=\"btn-approve approved\" disabled>✓ Proposta aprovada</button>"
      : "<button type=\"button\" class=\"btn-approve\" id=\"approveBtn\">Aprovar proposta</button>")
    + "</div>"
    + "<div class=\"share-menu\" id=\"shareMenu\">"
    + "<a class=\"share-opt\" href=\"" + escHtml(waUrl) + "\" target=\"_blank\" rel=\"noopener\">WhatsApp</a>"
    + "<a class=\"share-opt\" href=\"" + escHtml(mailUrl) + "\">E-mail</a>"
    + "<button type=\"button\" class=\"share-opt\" id=\"copyLinkBtn\">Copiar link</button>"
    + "</div></div>"
    + "<div class=\"approve-msg\" id=\"approveMsg\" hidden></div>"
    + "<header><div class=\"head-row\"><div><div class=\"logo\">hyperview</div><div class=\"logo-sub\">MARKETING E EVENTOS</div></div>"
    + "<div class=\"head-right\"><div class=\"doc-title\">PROPOSTA COMERCIAL</div><div class=\"doc-meta\">CÓDIGO " + escHtml(m.propCode) + " &nbsp;·&nbsp; DATA " + hvFmtDate(m.emission) + "</div></div></div>"
    + "<hr class=\"rule\">"
    + "<div class=\"co-line\"><div><b>" + escHtml(m.company.name.toUpperCase()) + "</b> &nbsp;·&nbsp; CNPJ " + escHtml(m.company.cnpj) + "</div><div>" + escHtml(m.company.email) + "</div></div>"
    + "<div class=\"co-line muted\"><div>Telefone: " + escHtml(m.company.phone) + "</div><div>" + escHtml(m.company.site) + "</div></div></header>"
    + "<section class=\"client-card\"><div class=\"card-head\"><span>CLIENTE</span><span>DADOS DO CONTRATANTE</span></div>"
    + "<div class=\"cell\"><label>NOME / RAZÃO SOCIAL</label><div class=\"name\">" + escHtml(m.client.name) + "</div></div>"
    + "<div class=\"cells-2\"><div class=\"cell\"><label>" + escHtml(m.client.docLabel || "CNPJ") + "</label><div class=\"val\">" + escHtml(m.client.doc || "—") + "</div></div>"
    + "<div class=\"cell\"><label>A/C — CONTATO</label><div class=\"val\">" + escHtml(m.contactPerson) + "</div></div></div></section>"
    + "<h2 class=\"sec\">SOBRE O PROJETO</h2>"
    + "<div class=\"project-box\">"
    + (m.eventDesc ? "<p>" + escHtml(m.eventDesc) + "</p>" : "")
    + "<hr class=\"inner-rule\">"
    + "<p><b>Local:</b> " + escHtml(m.venue) + "</p>"
    + "<p><b>Período:</b> " + hvFmtDate(m.startDate) + " a " + hvFmtDate(m.endDate) + " — " + m.days + " diárias</p></div>"
    + "<h2 class=\"sec\">DETALHES DO INVESTIMENTO</h2>" + itemsHtml
    + "<div class=\"summary\">" + summary + "</div>"
    + "<div class=\"pay-box\"><div class=\"titlebar\">CONDIÇÕES DE PAGAMENTO</div>"
    + "<p>" + escHtml(payTxt) + "</p>"
    + "<p><b>Formas de pagamento:</b> PIX, fatura de locação ou cartão de crédito.</p></div>"
    + "<p class=\"obs\">Observação: as unifilas de isolamento do equipamento são por conta do contratante (cliente), que as fornece e instala — a Hyperview não fornece unifilas.</p>"
    + "<p class=\"validity\">" + validity + "</p>"
    + "<p class=\"contact-line\">" + escHtml(m.company.email) + " | " + escHtml(m.company.phone) + "</p>"
    + "<h2 class=\"sec\">ANEXO — DESENHO TÉCNICO DE INSTALAÇÃO DO HYPERTALK</h2>" + annex
    + "<h2 class=\"sec\">ESPECIFICAÇÕES TÉCNICAS — HYPERTALK</h2>"
    + "<div class=\"tblwrap\"><table class=\"specs\"><thead><tr><th>Item</th><th>Descrição</th></tr></thead><tbody>" + specRows + "</tbody></table></div>"
    + "<div class=\"obs-box\"><div class=\"titlebar\">OBSERVAÇÕES IMPORTANTES</div><ul>" + obsLis + "</ul></div>"
    + "<a class=\"btn\" href=\"" + pdfUrl + "\">Baixar PDF da proposta</a>"
    + "<footer>Hyperview Marketing e Eventos · CNPJ 49.904.720/0001-70<br>contato@hyperview.com.br · (21) 98729-6134 · www.hyperview.com.br</footer>"
    + "<script>(function(){"
    + "var menu=document.getElementById('shareMenu'),sb=document.getElementById('shareBtn');"
    + "function closeMenu(){if(menu)menu.classList.remove('open');}"
    + "if(sb&&menu){sb.addEventListener('click',function(e){e.stopPropagation();menu.classList.toggle('open');});"
    + "menu.addEventListener('click',function(e){if(e.target.closest('a,button'))closeMenu();});"
    + "document.addEventListener('click',function(e){if(!menu.contains(e.target)&&e.target!==sb)closeMenu();});"
    + "document.addEventListener('keydown',function(e){if(e.key==='Escape')closeMenu();});}"
    + "var cp=document.getElementById('copyLinkBtn');"
    + "if(cp){cp.addEventListener('click',function(){var u=window.location.href.split('?')[0].split('#')[0];"
    + "function done(){cp.textContent='Link copiado!';setTimeout(function(){cp.textContent='Copiar link';},2000);}"
    + "function fb(){var t=document.createElement('textarea');t.value=u;document.body.appendChild(t);t.select();try{document.execCommand('copy');done();}catch(e){window.prompt('Copie o link:',u);}t.remove();}"
    + "if(navigator.clipboard&&navigator.clipboard.writeText){navigator.clipboard.writeText(u).then(done,function(){fb();});}else{fb();}"
    + "});}"
    + "var ab=document.getElementById('approveBtn'),am=document.getElementById('approveMsg');"
    + "if(ab){ab.addEventListener('click',async function(){ab.disabled=true;ab.textContent='Aprovando...';"
    + "try{var r=await fetch('approve',{method:'POST'});var d=await r.json();if(!r.ok)throw new Error(d.error||'Não foi possível aprovar a proposta.');"
    + "ab.textContent='✓ Proposta aprovada';ab.classList.add('approved');"
    + "if(am){am.hidden=false;am.textContent='Proposta aprovada! O PDF está sendo baixado.';am.className='approve-msg ok';}"
    + "var a=document.createElement('a');a.href='pdf';a.setAttribute('download','');document.body.appendChild(a);a.click();a.remove();}"
    + "catch(e){ab.disabled=false;ab.textContent='Aprovar proposta';if(am){am.hidden=false;am.textContent=e.message;am.className='approve-msg err';}}"
    + "});}"
    + "})();</script>"
    + "</div></body></html>";
  return new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
}

async function publicProposalPdf(req, params) {
  var b = await loadPublicProposal(params.token);
  var out = await proposalPdfBytes(b.proposal.id);
  return new Response(out.bytes, {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": 'inline; filename="' + (b.proposal.code || "proposta") + '.pdf"',
      "Cache-Control": "no-store",
    },
  });
}

/* Aprovação pública da proposta: POST /p/:token/approve (sem auth).
 * Só aprova proposta Enviado; Aprovado é idempotente (already:true);
 * Rascunho/Arquivado → 409; token inválido → 404. Não cria contrato —
 * só muda o status, como no CRM. */
async function approvePublicProposal(req, params) {
  await ensurePublicTokenCol();
  var p = await qOne("SELECT * FROM proposals WHERE public_token = ?", params.token);
  if (!p) throw new HttpErr(404, "Proposta não encontrada");
  if (p.status === "Aprovado") return { ok: true, status: "Aprovado", already: true };
  if (p.status !== "Enviado") throw new HttpErr(409, "Esta proposta não pode ser aprovada (status atual: " + p.status + ")");
  await qRun("UPDATE proposals SET status = 'Aprovado' WHERE id = ? AND status = 'Enviado'", p.id);
  return { ok: true, status: "Aprovado", already: false };
}

/* Desenho técnico do HyperTalk (JPEG do KV, mesma imagem do anexo do
 * PDF) servido para a página pública — sem auth, sem embutir base64 na
 * página. Sem a imagem no KV, 404 (a página mostra uma nota). */
async function publicTechImage() {
  try {
    var buf = await globalThis.CRM_KV.get("app/desenho-tecnico-hypertalk.jpg", "arrayBuffer");
    if (!buf) return j({ error: "Imagem não encontrada" }, 404);
    return new Response(new Uint8Array(buf), {
      headers: { "Content-Type": "image/jpeg", "Cache-Control": "public, max-age=3600" },
    });
  } catch (e) {
    return j({ error: "Imagem não encontrada" }, 404);
  }
}

function publicLinkUrls(url, token) {
  return { url: url.origin + "/p/" + token, pdf_url: url.origin + "/p/" + token + "/pdf" };
}

async function getPublicLink(req, params, url) {
  var p = await qOne("SELECT * FROM proposals WHERE id = ?", params.id);
  if (!p) throw new HttpErr(404, "Proposta não encontrada");
  p = await ensureProposalToken(p);
  return publicLinkUrls(url, p.public_token);
}

async function regeneratePublicLink(req, params, url) {
  var p = await qOne("SELECT * FROM proposals WHERE id = ?", params.id);
  if (!p) throw new HttpErr(404, "Proposta não encontrada");
  await ensurePublicTokenCol();
  var t = newPublicToken();
  await qRun("UPDATE proposals SET public_token = ? WHERE id = ?", t, params.id);
  return publicLinkUrls(url, t);
}

// ---------------------------------------------------------------- contracts
const CONTRACT_FIELDS = ["proposal_id", "client_id", "signatory_name", "signatory_cpf", "signatory_rg", "signatory_address", "signatory_emails", "installation_address", "installation_contact_name", "installation_contact_whatsapp", "billing_contact_name", "billing_contact_email", "items", "travel_costs", "production_costs", "discount", "contract_value", "tax_value", "status", "autentique_document_id", "signed_at"];

async function listContracts(req, params, url) {
  const status = url.searchParams.get("status");
  let sql = "SELECT ct.*, COALESCE(c.nome_fantasia, c.razao_social) AS client_name FROM contracts ct LEFT JOIN clients c ON c.id = ct.client_id";
  const args = [];
  if (status) { sql += " WHERE ct.status = ?"; args.push(status); }
  sql += " ORDER BY ct.created_at DESC LIMIT 200";
  const rows = await qAll(sql, ...args);
  return rows.map((r) => ({ ...normContract(r), client_name: r.client_name }));
}

async function createContract(req) {
  const b = await bodyJson(req);
  if (b.client_id) {
    const cl = await qOne("SELECT id FROM clients WHERE id = ?", b.client_id);
    if (!cl) throw new HttpErr(400, "client_id não encontrado");
  }
  if (b.proposal_id) {
    const pr = await qOne("SELECT id FROM proposals WHERE id = ?", b.proposal_id);
    if (!pr) throw new HttpErr(400, "proposal_id não encontrado");
  }
  const id = crypto.randomUUID();
  const code = await nextCode("contracts", "CONT");
  const value = b.contract_value !== undefined && b.contract_value !== null ? Number(b.contract_value) : totalsFromBody(b);
  // tax_value: imposto do Simples do contrato, campo editável. Não entra no
  // total_value do contrato (custo interno) nem no PDF (doc do cliente).
  const taxValue = b.tax_value !== undefined && b.tax_value !== null ? Number(b.tax_value) : null;
  await qRun(
    "INSERT INTO contracts (id, code, proposal_id, client_id, signatory_name, signatory_cpf, signatory_rg, signatory_address, signatory_emails, installation_address, installation_contact_name, installation_contact_whatsapp, billing_contact_name, billing_contact_email, items, travel_costs, production_costs, discount, contract_value, tax_value, status, autentique_document_id, signed_at, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
    id, code, b.proposal_id || null, b.client_id || null, b.signatory_name || null, b.signatory_cpf || null,
    b.signatory_rg || null, b.signatory_address || null, b.signatory_emails || null, b.installation_address || null,
    b.installation_contact_name || null, b.installation_contact_whatsapp || null, b.billing_contact_name || null,
    b.billing_contact_email || null, JSON.stringify(Array.isArray(b.items) ? b.items : parseMaybe(b.items) || []),
    Number(b.travel_costs) || 0, Number(b.production_costs) || 0, Number(b.discount) || 0, value, taxValue,
    b.status || "Ativo", b.autentique_document_id || null, b.signed_at || null, nowIso()
  );
  return j(normContract(await qOne("SELECT * FROM contracts WHERE id = ?", id)), 201);
}

async function getContract(req, params) {
  const c = await qOne("SELECT * FROM contracts WHERE id = ?", params.id);
  if (!c) throw new HttpErr(404, "Contrato não encontrado");
  const out = normContract(c);
  if (c.client_id) out.client = await qOne("SELECT * FROM clients WHERE id = ?", c.client_id);
  if (c.proposal_id) out.proposal = normProposal(await qOne("SELECT * FROM proposals WHERE id = ?", c.proposal_id));
  return out;
}

async function updateContract(req, params) {
  const b = await bodyJson(req);
  const row = await updateRow("contracts", params.id, CONTRACT_FIELDS, b, "Contrato não encontrado");
  return normContract(row);
}

async function deleteContract(req, params) {
  const c = await qOne("SELECT id FROM contracts WHERE id = ?", params.id);
  if (!c) throw new HttpErr(404, "Contrato não encontrado");
  await qRun("UPDATE contracts SET status = 'Arquivado' WHERE id = ?", params.id);
  return { ok: true, id: params.id, status: "Arquivado" };
}

async function loadContractBundle(id) {
  const c = await qOne("SELECT * FROM contracts WHERE id = ?", id);
  if (!c) throw new HttpErr(404, "Contrato não encontrado");
  const p = c.proposal_id ? await qOne("SELECT * FROM proposals WHERE id = ?", c.proposal_id) : null;
  const cl = c.client_id ? await qOne("SELECT * FROM clients WHERE id = ?", c.client_id) : null;
  const settings = await getAllSettings();
  return { contract: normContract(c), proposal: p ? normProposal(p) : null, client: cl, settings, raw: c };
}

async function contractPdf(req, params) {
  const { contract, proposal, client, settings } = await loadContractBundle(params.id);
  const bytes = generateContractPDF(contract, proposal, client, settings);
  return new Response(bytes, {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": 'inline; filename="' + (contract.code || "contrato") + '.pdf"',
      "Cache-Control": "no-store",
    },
  });
}

async function contractPreview(req, params) {
  const { contract, proposal, client, settings } = await loadContractBundle(params.id);
  return { html: contractPreviewHtml(contract, proposal, client, settings) };
}

async function sendSignature(req, params) {
  const b = await bodyJson(req);
  if (b.confirm !== true) throw new HttpErr(400, "Envio para assinatura exige confirm=true");
  const key = globalThis.AUTENTIQUE_API_KEY;
  if (!key) throw new HttpErr(503, "Autentique não configurado — configure o secret AUTENTIQUE_API_KEY");
  const { contract, proposal, client, settings, raw } = await loadContractBundle(params.id);
  const clientName = raw.signatory_name || (client && (client.contact_name || client.razao_social)) || "Cliente";
  const clientEmail = (raw.signatory_emails ? String(raw.signatory_emails).split(/[;,]/)[0].trim() : "") || (client && client.email) || "";
  if (!clientEmail) throw new HttpErr(400, "Contrato/cliente sem e-mail para assinatura");
  const pdfBytes = generateContractPDF(contract, proposal, client, settings);
  // Posições das assinaturas/rubricas já definidas dentro de autentique.js.
  const res = await autentiqueCreateDocument({
    apiKey: key,
    pdfBytes,
    filename: (contract.code || "contrato") + ".pdf",
    signers: [
      { name: "Hyperview Marketing e Eventos", email: "hyperviewbrasil@gmail.com" },
      { name: clientName, email: clientEmail },
    ],
    sandbox: b.sandbox === true,
  });
  await qRun("UPDATE contracts SET autentique_document_id = ? WHERE id = ?", res.document_id, raw.id);
  return { document_id: res.document_id, link: res.link, status: res.status };
}

/* Grava o último estado de assinatura conhecido (API Autentique) no contrato.
   É o que a lista mostra entre uma consulta e outra — e o que o webhook
   da Autentique atualiza em tempo real quando o documento muda. */
async function saveSignatureState(c, st) {
  const sigState = JSON.stringify({
    status: st.status || null, finished: !!st.finished,
    signers: (st.signers || []).map((s) => ({ name: s.name || "", email: s.email || "", viewed_at: s.viewed_at || null, signed_at: s.signed_at || null, rejected_at: s.rejected_at || null })),
    updated_at: nowIso(),
  });
  await qRun("UPDATE contracts SET signature_state = ? WHERE id = ?", sigState, c.id);
  if (st.finished && !c.signed_at) {
    await qRun(
      "UPDATE contracts SET signed_at = ?, status = ? WHERE id = ?",
      nowIso(), c.status === "Concluído" ? "Concluído" : "Assinado", c.id
    );
  }
  return sigState;
}

async function signatureStatus(req, params) {
  const key = globalThis.AUTENTIQUE_API_KEY;
  if (!key) throw new HttpErr(503, "Autentique não configurado — configure o secret AUTENTIQUE_API_KEY");
  const c = await qOne("SELECT * FROM contracts WHERE id = ?", params.id);
  if (!c) throw new HttpErr(404, "Contrato não encontrado");
  if (!c.autentique_document_id) throw new HttpErr(400, "Contrato ainda não enviado para assinatura");
  const st = await autentiqueGetStatus({ apiKey: key, document_id: c.autentique_document_id });
  // hvNormalizeDocument devolve status 'signed'/'pending'/'rejected' + o
  // booleano finished — o código antigo comparava status === 'finished'
  // (nunca verdadeiro) e o contrato nunca migrava para Assinado.
  await saveSignatureState(c, st);
  return {
    status: st.status, finished: !!st.finished, document_id: st.document_id, name: st.name,
    sandbox: !!st.sandbox, created_at: st.created_at || null,
    signed_file_url: st.signed_file_url || null, original_file_url: st.original_file_url || null,
    signers: st.signers || [],
  };
}

/* Link de assinatura de um signatário, gerado pela API sem painel.
   O link aparece na lista de contratos e na aba Assinatura do contrato. */
async function signatureLink(req, params) {
  const key = globalThis.AUTENTIQUE_API_KEY;
  if (!key) throw new HttpErr(503, "Autentique não configurado — configure o secret AUTENTIQUE_API_KEY");
  const b = await bodyJson(req);
  const c = await qOne("SELECT * FROM contracts WHERE id = ?", params.id);
  if (!c) throw new HttpErr(404, "Contrato não encontrado");
  if (!c.autentique_document_id) throw new HttpErr(400, "Contrato ainda não enviado para assinatura");
  if (!b.public_id || !/^[0-9a-f]{32}$/i.test(b.public_id)) throw new HttpErr(400, "public_id do signatário inválido");
  const st = await autentiqueGetStatus({ apiKey: key, document_id: c.autentique_document_id });
  const sg = (st.signers || []).find((s) => s.public_id === b.public_id);
  if (!sg) throw new HttpErr(404, "Signatário não encontrado neste documento");
  if (sg.signed_at) throw new HttpErr(400, "Este signatário já assinou");
  const shortLink = await autentiqueCreateSignatureLink({ apiKey: key, public_id: b.public_id });
  return { short_link: shortLink, signer_name: sg.name, signer_email: sg.email };
}

/* Webhooks em tempo real: os receptores (autentique-webhook e asaas-webhook)
   repassam cada evento para cá com o segredo compartilhado WEBHOOK_SECRET.
   O CRM confere o estado na API de origem e atualiza o D1 — a lista passa
   a refletir o evento em segundos, sem esperar o "Atualizar status". */
function webhookSecretOk(req) {
  const secret = globalThis.WEBHOOK_SECRET || "";
  const got = req.headers.get("x-webhook-secret") || "";
  if (!secret || got.length !== secret.length) return false;
  let diff = 0;
  for (let i = 0; i < secret.length; i++) diff |= secret.charCodeAt(i) ^ got.charCodeAt(i);
  return diff === 0;
}

async function webhookAutentique(req) {
  if (!webhookSecretOk(req)) throw new HttpErr(401, "webhook não autorizado");
  const b = await bodyJson(req);
  const docId = b.document_id || (b.event && b.event.data && b.event.data.id) || null;
  if (!docId) return { ok: false, reason: "sem document_id" };
  const key = globalThis.AUTENTIQUE_API_KEY;
  if (!key) throw new HttpErr(503, "Autentique não configurado");
  const c = await qOne("SELECT * FROM contracts WHERE autentique_document_id = ?", docId);
  if (!c) return { ok: false, reason: "contrato não encontrado para este documento" };
  const st = await autentiqueGetStatus({ apiKey: key, document_id: docId });
  await saveSignatureState(c, st);
  return { ok: true, contract: c.code, finished: !!st.finished };
}

async function webhookAsaas(req) {
  if (!webhookSecretOk(req)) throw new HttpErr(401, "webhook não autorizado");
  const b = await bodyJson(req);
  if (b.customer && b.customer.id) return webhookAsaasCustomer(b);
  const pay = b.payment || null;
  if (!pay || !pay.id) return { ok: false, reason: "sem pagamento nem cliente no evento" };
  const clients = await qAll("SELECT id, asaas_customer_id FROM clients WHERE asaas_customer_id IS NOT NULL");
  const byAsaasId = new Map(clients.map((cl) => [cl.asaas_customer_id, cl]));
  const ok = await upsertAsaasPayment(pay, byAsaasId);
  return { ok, payment: pay.id, status: pay.status || null };
}

/* Busca um cliente no Asaas: objeto | null (404) | lança nos demais erros. */
async function asaasGetCustomer(id) {
  const r = await fetch("https://api.asaas.com/v3/customers/" + encodeURIComponent(id), {
    headers: { access_token: globalThis.ASAAS_API_KEY, Accept: "application/json", "User-Agent": "HyperCRM/2.0 (Hyperview)" },
  });
  if (r.status === 404) return null;
  const text = await r.text();
  if (!r.ok) throw new HttpErr(502, "Asaas HTTP " + r.status + ": " + text.slice(0, 200));
  return JSON.parse(text);
}

/* Eventos de cliente do Asaas (CUSTOMER_CREATED/UPDATED/DELETED/RESTORED):
   fallback — o Asaas NÃO emite esses eventos hoje (verificado 08/12/2026:
   a documentação oficial não lista a categoria Clientes e a API rejeita
   CUSTOMER_* como inválido). A sincronização de clientes roda por
   reconciliação agendada (syncAsaas); este handler fica pronto caso o
   Asaas passe a emitir os eventos. Quando acionado, o CRM confere o estado
   na API de origem e atualiza o D1. Exclusão no Asaas = exclusão lógica
   no CRM (deleted_at): o cliente some da lista, mas propostas, contratos e
   pagamentos vinculados continuam íntegros. */
async function webhookAsaasCustomer(b) {
  const ev = b.event || "";
  const cust = b.customer;
  if (!globalThis.ASAAS_API_KEY) throw new HttpErr(503, "Asaas não configurado — configure o secret ASAAS_API_KEY");
  const row = await qOne("SELECT * FROM clients WHERE asaas_customer_id = ?", cust.id);
  if (ev === "CUSTOMER_DELETED") {
    if (!row) return { ok: false, reason: "cliente não encontrado no CRM" };
    if (await asaasGetCustomer(cust.id)) return { ok: false, reason: "cliente ainda existe no Asaas — evento ignorado" };
    await qRun("UPDATE clients SET deleted_at = ? WHERE id = ?", nowIso(), row.id);
    return { ok: true, client: row.id, deleted: true };
  }
  if (ev === "CUSTOMER_RESTORED") {
    if (!row) return { ok: false, reason: "cliente não encontrado no CRM" };
    await qRun("UPDATE clients SET deleted_at = NULL WHERE id = ?", row.id);
    return { ok: true, client: row.id, restored: true };
  }
  if (ev === "CUSTOMER_CREATED" || ev === "CUSTOMER_UPDATED") {
    const live = await asaasGetCustomer(cust.id);
    if (!live) {
      // Sumiu do Asaas entre o evento e a conferência → trata como exclusão.
      if (row) await qRun("UPDATE clients SET deleted_at = ? WHERE id = ?", nowIso(), row.id);
      return { ok: true, client: row ? row.id : null, deleted: !!row };
    }
    const digits = String(live.cpfCnpj || "").replace(/\D/g, "");
    const name = live.name || null;
    const phone = live.mobilePhone || live.phone || null;
    if (row) {
      await qRun("UPDATE clients SET cnpj = ?, razao_social = ?, nome_fantasia = ?, email = ?, whatsapp = ?, asaas_sync_status = 'synced', asaas_sync_error = NULL, deleted_at = NULL WHERE id = ?",
        digits || row.cnpj, name || row.razao_social, name || row.nome_fantasia, live.email || null, phone, row.id);
      return { ok: true, client: row.id, updated: true };
    }
    const byCnpj = digits ? await qOne("SELECT * FROM clients WHERE cnpj = ?", digits) : null;
    if (byCnpj) {
      await qRun("UPDATE clients SET asaas_customer_id = ?, razao_social = ?, nome_fantasia = ?, email = ?, whatsapp = ?, asaas_sync_status = 'synced', asaas_sync_error = NULL, deleted_at = NULL WHERE id = ?",
        live.id, name || byCnpj.razao_social, name || byCnpj.nome_fantasia, live.email || null, phone, byCnpj.id);
      return { ok: true, client: byCnpj.id, updated: true };
    }
    const id = crypto.randomUUID();
    await qRun("INSERT INTO clients (id, cnpj, razao_social, nome_fantasia, contact_name, whatsapp, email, address, asaas_customer_id, asaas_sync_status, asaas_sync_error, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
      id, digits || null, name, name, null, phone, live.email || null, null, live.id, "synced", null, nowIso());
    return { ok: true, client: id, created: true };
  }
  return { ok: false, reason: "evento de cliente não tratado: " + ev };
}

/* PDF assinado (Autentique files.signed) — proxy para o visualizador do app.
   Se o documento ainda não foi assinado por todos, 404 com motivo claro. */
async function signedPdf(req, params) {
  const key = globalThis.AUTENTIQUE_API_KEY;
  if (!key) throw new HttpErr(503, "Autentique não configurado — configure o secret AUTENTIQUE_API_KEY");
  const c = await qOne("SELECT * FROM contracts WHERE id = ?", params.id);
  if (!c) throw new HttpErr(404, "Contrato não encontrado");
  if (!c.autentique_document_id) throw new HttpErr(400, "Contrato ainda não enviado para assinatura");
  const st = await autentiqueGetStatus({ apiKey: key, document_id: c.autentique_document_id });
  if (!st.finished || !st.signed_file_url) {
    throw new HttpErr(404, st.finished ? "PDF assinado ainda não disponível na Autentique" : "Documento ainda não assinado por todos os signatários");
  }
  let r;
  try {
    r = await fetch(st.signed_file_url, { headers: { "User-Agent": "HyperCRM/2.0 (Hyperview)" } });
  } catch (e) {
    throw new HttpErr(502, "Não foi possível baixar o PDF assinado da Autentique");
  }
  if (!r.ok) throw new HttpErr(502, "Autentique devolveu HTTP " + r.status + " ao baixar o PDF assinado");
  const buf = await r.arrayBuffer();
  return new Response(buf, {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": 'inline; filename="' + (c.code || "contrato") + '-assinado.pdf"',
      "Cache-Control": "no-store",
    },
  });
}

// ---------------------------------------------------------------- invoices / payments / expenses
const INVOICE_FIELDS = ["contract_id", "installments", "billing_status", "revenue", "expenses", "profit"];

async function listInvoices(req, params, url) {
  const cid = url.searchParams.get("contract_id");
  const rows = cid
    ? await qAll("SELECT * FROM invoices WHERE contract_id = ? ORDER BY rowid DESC LIMIT 200", cid)
    : await qAll("SELECT * FROM invoices ORDER BY rowid DESC LIMIT 200");
  return rows.map(normInvoice);
}

async function createInvoice(req) {
  const b = await bodyJson(req);
  if (!b.contract_id) throw new HttpErr(400, "Informe contract_id");
  const ct = await qOne("SELECT id FROM contracts WHERE id = ?", b.contract_id);
  if (!ct) throw new HttpErr(400, "contract_id não encontrado");
  const id = crypto.randomUUID();
  const revenue = b.revenue !== undefined && b.revenue !== null ? Number(b.revenue) : null;
  const expenses = b.expenses !== undefined && b.expenses !== null ? Number(b.expenses) : null;
  const profit = b.profit !== undefined && b.profit !== null
    ? Number(b.profit)
    : (revenue !== null && expenses !== null ? revenue - expenses : null);
  await qRun(
    "INSERT INTO invoices (id, contract_id, installments, billing_status, revenue, expenses, profit) VALUES (?,?,?,?,?,?,?)",
    id, b.contract_id, JSON.stringify(Array.isArray(b.installments) ? b.installments : parseMaybe(b.installments) || []),
    b.billing_status || "Pendente", revenue, expenses, profit
  );
  return j(normInvoice(await qOne("SELECT * FROM invoices WHERE id = ?", id)), 201);
}

async function updateInvoice(req, params) {
  const b = await bodyJson(req);
  const row = await updateRow("invoices", params.id, INVOICE_FIELDS, b, "Fatura não encontrada");
  return normInvoice(row);
}

async function listPayments(req, params, url) {
  const status = url.searchParams.get("status");
  const clientId = url.searchParams.get("client_id");
  const conds = [], args = [];
  if (status) { conds.push("status = ?"); args.push(status); }
  if (clientId) { conds.push("client_id = ?"); args.push(clientId); }
  let sql = "SELECT * FROM payments";
  if (conds.length) sql += " WHERE " + conds.join(" AND ");
  sql += " ORDER BY due_date DESC LIMIT 200";
  return qAll(sql, ...args);
}

async function listExpenses(req, params, url) {
  const cid = url.searchParams.get("contract_id");
  return cid
    ? await qAll("SELECT * FROM expenses WHERE contract_id = ? ORDER BY date DESC LIMIT 200", cid)
    : await qAll("SELECT * FROM expenses ORDER BY date DESC LIMIT 200");
}

async function createExpense(req) {
  const b = await bodyJson(req);
  if (!b.contract_id) throw new HttpErr(400, "Informe contract_id");
  if (b.value === undefined || b.value === null) throw new HttpErr(400, "Informe value");
  const id = crypto.randomUUID();
  await qRun(
    "INSERT INTO expenses (id, contract_id, type, description, value, date) VALUES (?,?,?,?,?,?)",
    id, b.contract_id, b.type || null, b.description || null, Number(b.value), b.date || nowIso().slice(0, 10)
  );
  return j(await qOne("SELECT * FROM expenses WHERE id = ?", id), 201);
}

async function deleteExpense(req, params) {
  const e = await qOne("SELECT id FROM expenses WHERE id = ?", params.id);
  if (!e) throw new HttpErr(404, "Despesa não encontrada");
  await qRun("DELETE FROM expenses WHERE id = ?", params.id);
  return { ok: true, deleted: params.id };
}

// ---------------------------------------------------------------- Asaas sync
async function asaasFetch(path) {
  const r = await fetch("https://api.asaas.com/v3" + path, {
    headers: { access_token: globalThis.ASAAS_API_KEY, Accept: "application/json", "User-Agent": "HyperCRM/2.0 (Hyperview)" },
  });
  const text = await r.text();
  if (!r.ok) throw new HttpErr(502, "Asaas HTTP " + r.status + ": " + text.slice(0, 200));
  return JSON.parse(text);
}

async function asaasPost(path, body) {
  const r = await fetch("https://api.asaas.com/v3" + path, {
    method: "POST",
    headers: { access_token: globalThis.ASAAS_API_KEY, Accept: "application/json", "Content-Type": "application/json", "User-Agent": "HyperCRM/2.0 (Hyperview)" },
    body: JSON.stringify(body),
  });
  const text = await r.text();
  let data = null;
  try { data = JSON.parse(text); } catch (e) { /* corpo não-JSON */ }
  return { ok: r.ok, status: r.status, data, text };
}

/* Telefone no formato que o Asaas aceita: (DD) NNNNN-NNNN / (DD) NNNN-NNNN.
   Sem DDD ou com dígitos inválidos → null (o campo é omitido no envio). */
function formatPhoneBR(v) {
  const d = String(v || "").replace(/\D/g, "");
  if (d.length === 11) return "(" + d.slice(0, 2) + ") " + d.slice(2, 7) + "-" + d.slice(7);
  if (d.length === 10) return "(" + d.slice(0, 2) + ") " + d.slice(2, 6) + "-" + d.slice(6);
  return null;
}

/* Cria o cliente no Asaas (ou localiza pelo CNPJ se já existir lá).
   Retorna {status:"synced", id, created} | {status:"not_configured", message}
   | {status:"error", message}. Nunca lança — o cadastro local não depende dele. */
async function asaasCreateOrFindCustomer(c) {
  if (!globalThis.ASAAS_API_KEY) return { status: "not_configured", message: "Asaas não configurado no Worker" };
  const digits = String(c.cnpj || "").replace(/\D/g, "");
  const phone = formatPhoneBR(c.whatsapp);
  const base = {
    name: c.razao_social || c.nome_fantasia || c.name || "Cliente",
    cpfCnpj: digits || undefined,
    email: c.email || undefined,
    externalReference: c.id || undefined,
  };
  for (const k of Object.keys(base)) if (base[k] === undefined) delete base[k];
  const withPhone = phone ? { ...base, phone, mobilePhone: phone } : { ...base };
  try {
    let res = await asaasPost("/customers", withPhone);
    if (res.ok && res.data && res.data.id) return { status: "synced", id: res.data.id, created: true };
    // Telefone rejeitado pelo Asaas → tenta de novo sem telefone.
    if (res.status === 400 && phone && /telefone|phone/i.test(JSON.stringify(res.data || ""))) {
      res = await asaasPost("/customers", base);
      if (res.ok && res.data && res.data.id) return { status: "synced", id: res.data.id, created: true };
    }
    // 400 geralmente = cliente já existe no Asaas com esse CNPJ → busca o id.
    if (res.status === 400 && digits) {
      try {
        const found = await asaasFetch("/customers?cpfCnpj=" + digits + "&limit=1");
        const first = (found.data || [])[0];
        if (first && first.id) return { status: "synced", id: first.id, created: false };
      } catch (e) { /* cai no erro abaixo */ }
    }
    const msg = (res.data && res.data.errors && res.data.errors[0] && res.data.errors[0].description) || ("Asaas HTTP " + res.status);
    return { status: "error", message: String(msg).slice(0, 200) };
  } catch (e) {
    return { status: "error", message: String((e && e.message) || e).slice(0, 200) };
  }
}

/* Insere/atualiza um pagamento do Asaas no D1 (mesma regra do sync).
   Usado pelo sync manual e pelo webhook do Asaas (tempo real). */
async function upsertAsaasPayment(pay, byAsaasId) {
  if (!pay || !pay.id) return false;
  let contract_id = null;
  const hay = String(pay.externalReference || "") + " " + String(pay.description || "");
  const m = hay.match(/(CONT|PROP)-\d{4}-\d{4}/);
  if (m) {
    if (m[1] === "CONT") {
      const ct = await qOne("SELECT id FROM contracts WHERE code = ?", m[0]);
      if (ct) contract_id = ct.id;
    } else {
      const pr = await qOne("SELECT id FROM proposals WHERE code = ?", m[0]);
      if (pr) {
        const ct = await qOne("SELECT id FROM contracts WHERE proposal_id = ? ORDER BY created_at DESC LIMIT 1", pr.id);
        if (ct) contract_id = ct.id;
      }
    }
  }
  const client = byAsaasId ? byAsaasId.get(pay.customer) : null;
  const row = await qOne("SELECT id FROM payments WHERE asaas_payment_id = ?", pay.id);
  if (row) {
    await qRun(
      "UPDATE payments SET client_id = ?, contract_id = ?, value = ?, due_date = ?, status = ?, billing_type = ?, description = ? WHERE asaas_payment_id = ?",
      client ? client.id : null, contract_id, pay.value ?? null, pay.dueDate || null,
      pay.status || null, pay.billingType || null, pay.description || null, pay.id
    );
  } else {
    await qRun(
      "INSERT INTO payments (id, asaas_payment_id, client_id, contract_id, value, due_date, status, billing_type, description) VALUES (?,?,?,?,?,?,?,?,?)",
      crypto.randomUUID(), pay.id, client ? client.id : null, contract_id, pay.value ?? null,
      pay.dueDate || null, pay.status || null, pay.billingType || null, pay.description || null
    );
  }
  return true;
}

/* Sincronização de clientes com o Asaas (manual e agendada).
   Importa/atualiza os clientes da lista viva do Asaas e marca como
   excluídos (deleted_at, lógico) os clientes do CRM cujo asaas_customer_id
   não aparece mais nela. O Asaas NÃO emite eventos de webhook de cliente
   (verificado 08/12/2026 na documentação e na API — CUSTOMER_* é inválido),
   então a sincronização em tempo real é a reconciliação agendada a cada
   5 minutos via POST /admin/sync-asaas-customers; o webhook de cliente
   (webhookAsaasCustomer) fica como fallback caso o Asaas passe a emitir.
   A marcação de exclusão só roda após a lista completa ser buscada sem
   erro (todas as páginas); uma falha no meio aborta antes daqui. */
async function syncAsaas(req, params, url, onlyCustomersArg) {
  if (!globalThis.ASAAS_API_KEY) {
    throw new HttpErr(503, "Asaas não configurado — configure o secret ASAAS_API_KEY");
  }
  const onlyCustomers = onlyCustomersArg === true || (url && url.searchParams.get("customers_only") === "1");
  const digits = (s) => String(s || "").replace(/\D/g, "");
  const existing = await qAll("SELECT id, cnpj, asaas_customer_id, asaas_sync_status, deleted_at FROM clients");
  const byCnpj = new Map(existing.map((c) => [digits(c.cnpj), c]));
  const byAsaasId = new Map(existing.filter((c) => c.asaas_customer_id).map((c) => [c.asaas_customer_id, c]));

  let clientes_atualizados = 0;
  let clientes_criados = 0;
  const criados = [];
  const liveIds = new Set();
  let offset = 0;
  for (;;) {
    const page = await asaasFetch("/customers?limit=100&offset=" + offset);
    const list = page.data || [];
    for (const cu of list) {
      liveIds.add(cu.id);
      const cnpj = digits(cu.cpfCnpj);
      if (!cnpj) continue;
      const found = byCnpj.get(cnpj);
      if (found) {
        if (found.asaas_customer_id !== cu.id || found.asaas_sync_status !== "synced" || found.deleted_at) {
          await qRun("UPDATE clients SET asaas_customer_id = ?, asaas_sync_status = 'synced', asaas_sync_error = NULL, deleted_at = NULL WHERE id = ?", cu.id, found.id);
          byAsaasId.set(cu.id, found);
        }
        clientes_atualizados++;
      } else {
        const id = crypto.randomUUID();
        await qRun(
          "INSERT INTO clients (id, cnpj, razao_social, nome_fantasia, contact_name, whatsapp, email, address, asaas_customer_id, asaas_sync_status, asaas_sync_error, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
          id, cnpj, cu.name || null, cu.name || null, null, cu.mobilePhone || cu.phone || null,
          cu.email || null, null, cu.id, "synced", null, nowIso()
        );
        byCnpj.set(cnpj, { id, cnpj, asaas_customer_id: cu.id });
        byAsaasId.set(cu.id, { id });
        clientes_atualizados++;
        clientes_criados++;
        criados.push({ razao_social: cu.name || null, cnpj });
      }
    }
    if (!page.hasMore || list.length < 100) break;
    offset += 100;
  }

  // Exclusões no Asaas: clientes do CRM com asaas_customer_id que não estão
  // mais na lista viva (a busca acima só termina após TODAS as páginas, sem
  // erro). Exclusão lógica: some da aba Clientes, sem apagar propostas,
  // contratos e pagamentos vinculados.
  let clientes_excluidos = 0;
  const excluidos = [];
  const linked = await qAll("SELECT id, razao_social, cnpj, asaas_customer_id FROM clients WHERE asaas_customer_id IS NOT NULL AND deleted_at IS NULL");
  for (const c of linked) {
    if (!liveIds.has(c.asaas_customer_id)) {
      await qRun("UPDATE clients SET deleted_at = ? WHERE id = ?", nowIso(), c.id);
      clientes_excluidos++;
      excluidos.push({ razao_social: c.razao_social, cnpj: c.cnpj });
    }
  }

  let pagamentos_importados = 0;
  if (!onlyCustomers) {
    offset = 0;
    for (;;) {
      const page = await asaasFetch("/payments?limit=100&offset=" + offset);
      const list = page.data || [];
      for (const pay of list) {
        if (await upsertAsaasPayment(pay, byAsaasId)) pagamentos_importados++;
      }
      if (!page.hasMore || list.length < 100) break;
      offset += 100;
    }
  }
  return { clientes_atualizados, clientes_criados, clientes_excluidos, pagamentos_importados, criados, excluidos };
}

/* Endpoint agendado (cron a cada 5 min): reconciliação só de clientes,
   autenticada pelo token de admin — o cron não tem login de usuário. */
async function syncAsaasCustomersAdmin(req, params, url) {
  checkAdminToken(req, "x-admin-token");
  return syncAsaas(req, params, url, true);
}

// ---------------------------------------------------------------- settlements
async function calcSettlement(ids, reimb) {
  const ph = ids.map(() => "?").join(",");
  const contracts = await qAll("SELECT * FROM contracts WHERE id IN (" + ph + ")", ...ids);
  const expenses = await qAll(
    "SELECT contract_id, COALESCE(SUM(value),0) AS v FROM expenses WHERE contract_id IN (" + ph + ") GROUP BY contract_id",
    ...ids
  );
  const costBy = new Map(expenses.map((e) => [e.contract_id, e.v]));
  let gross = 0, taxes = 0, costs = 0;
  const per_contract = contracts.map((c) => {
    const g = Number(c.contract_value) || 0;
    // Imposto do Simples: tax_value preenchido em CADA contrato (0 se null).
    const t = Number(c.tax_value) || 0;
    const co = Number(costBy.get(c.id)) || 0;
    gross += g; taxes += t; costs += co;
    return { id: c.id, code: c.code, gross: g, taxes: t, costs: co, net: g - t - co };
  });
  const reimbursements = (reimb || []).reduce((s, r) => s + (Number(r.value) || 0), 0);
  const net = gross - taxes - costs - reimbursements;
  return {
    gross, taxes, costs, reimbursements, net,
    daniel_share: net / 2, natan_share: net / 2,
    per_contract,
  };
}

async function settlementPreview(req) {
  const b = await bodyJson(req);
  const ids = Array.isArray(b.contract_ids) ? b.contract_ids : [];
  if (!ids.length) throw new HttpErr(400, "Informe contract_ids");
  return calcSettlement(ids, b.reimbursements || []);
}

async function getSettlementById(id) {
  const s = await qOne("SELECT * FROM settlements WHERE id = ?", id);
  if (!s) throw new HttpErr(404, "Fechamento não encontrado");
  const reimb = await qAll("SELECT * FROM reimbursements WHERE settlement_id = ? ORDER BY date ASC", id);
  return normSettlement(s, reimb);
}

async function createSettlement(req) {
  const b = await bodyJson(req);
  const ids = Array.isArray(b.contract_ids) ? b.contract_ids : [];
  if (!ids.length) throw new HttpErr(400, "Informe contract_ids");
  if (!b.period_label) throw new HttpErr(400, "Informe period_label");
  const calc = await calcSettlement(ids, b.reimbursements || []);
  const id = crypto.randomUUID();
  await qRun(
    "INSERT INTO settlements (id, period_label, contract_ids, gross, taxes, costs, reimbursements, net, daniel_share, natan_share, status, closed_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
    id, b.period_label, JSON.stringify(ids), calc.gross, calc.taxes, calc.costs,
    calc.reimbursements, calc.net, calc.daniel_share, calc.natan_share, "aberto", null
  );
  for (const r of (b.reimbursements || [])) {
    await qRun(
      "INSERT INTO reimbursements (id, settlement_id, paid_by, description, value, date) VALUES (?,?,?,?,?,?)",
      crypto.randomUUID(), id, r.paid_by || null, r.description || null,
      Number(r.value) || 0, r.date || nowIso().slice(0, 10)
    );
  }
  return j(await getSettlementById(id), 201);
}

async function closeSettlement(req, params) {
  const s = await qOne("SELECT id FROM settlements WHERE id = ?", params.id);
  if (!s) throw new HttpErr(404, "Fechamento não encontrado");
  await qRun("UPDATE settlements SET status = 'fechado', closed_at = ? WHERE id = ?", nowIso(), params.id);
  return getSettlementById(params.id);
}

async function listSettlements() {
  const rows = await qAll("SELECT * FROM settlements ORDER BY rowid DESC LIMIT 200");
  return rows.map((r) => normSettlement(r, []));
}

async function getSettlement(req, params) {
  return getSettlementById(params.id);
}

// ---------------------------------------------------------------- fiscal documents
// Faturas e NFS-e emitidas por contrato (tabela fiscal_documents).
const FISCAL_DOC_FIELDS = ["contract_id", "type", "number", "access_key", "portal_url", "competence_date", "value", "taker_name", "taker_cnpj", "status", "issued_at"];
const FISCAL_DOC_TYPES = ["fatura", "nfse"];

async function listFiscalDocuments(req, params, url) {
  const cid = url.searchParams.get("contract_id");
  const type = url.searchParams.get("type");
  const status = url.searchParams.get("status");
  const s = url.searchParams.get("search");
  const conds = [], args = [];
  if (cid) { conds.push("contract_id = ?"); args.push(cid); }
  if (type) { conds.push("type = ?"); args.push(type); }
  if (status) { conds.push("status = ?"); args.push(status); }
  if (s) {
    conds.push("(taker_name LIKE ? OR number LIKE ? OR access_key LIKE ?)");
    const like = "%" + s + "%";
    args.push(like, like, like);
  }
  let sql = "SELECT * FROM fiscal_documents";
  if (conds.length) sql += " WHERE " + conds.join(" AND ");
  sql += " ORDER BY rowid DESC LIMIT 200";
  return qAll(sql, ...args);
}

async function createFiscalDocument(req) {
  const b = await bodyJson(req);
  if (!b.contract_id) throw new HttpErr(400, "Informe contract_id");
  const ct = await qOne("SELECT id FROM contracts WHERE id = ?", b.contract_id);
  if (!ct) throw new HttpErr(400, "contract_id não encontrado");
  if (b.type && !FISCAL_DOC_TYPES.includes(b.type)) throw new HttpErr(400, "type deve ser 'fatura' ou 'nfse'");
  const id = crypto.randomUUID();
  await qRun(
    "INSERT INTO fiscal_documents (id, contract_id, type, number, access_key, portal_url, competence_date, value, taker_name, taker_cnpj, status, issued_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
    id, b.contract_id, b.type || null, b.number || null, b.access_key || null, b.portal_url || null,
    b.competence_date || null, b.value !== undefined && b.value !== null ? Number(b.value) : null,
    b.taker_name || null, b.taker_cnpj || null, b.status || null, b.issued_at || null
  );
  return j(await qOne("SELECT * FROM fiscal_documents WHERE id = ?", id), 201);
}

async function getFiscalDocument(req, params) {
  const d = await qOne("SELECT * FROM fiscal_documents WHERE id = ?", params.id);
  if (!d) throw new HttpErr(404, "Documento fiscal não encontrado");
  return d;
}

async function updateFiscalDocument(req, params) {
  const b = await bodyJson(req);
  if (b.type && !FISCAL_DOC_TYPES.includes(b.type)) throw new HttpErr(400, "type deve ser 'fatura' ou 'nfse'");
  return updateRow("fiscal_documents", params.id, FISCAL_DOC_FIELDS, b, "Documento fiscal não encontrado");
}

async function deleteFiscalDocument(req, params) {
  const d = await qOne("SELECT id FROM fiscal_documents WHERE id = ?", params.id);
  if (!d) throw new HttpErr(404, "Documento fiscal não encontrado");
  await qRun("DELETE FROM fiscal_documents WHERE id = ?", params.id);
  return { ok: true, deleted: params.id };
}

// ---------------------------------------------------------------- invoice-data
// Tudo para gerar a fatura e preparar a NFS-e de um contrato.
// Regra fiscal: competência < 2027-01-01 → locação sem ISS (STF Súmula
// Vinculante 31; fatura + contrato são o documento, sem NFS-e).
// Competência >= 2027-01-01 → NFS-e obrigatória (LC 214/2025 art. 60,
// código 99.04.01, locação de bens móveis).
const BANK_ACCOUNT = {
  bank: "461 - Asaas I.P S.A",
  agency: "0001",
  account: "6637857-1",
  holder: "HYPERVIEW MARKETING E EVENTOS",
  cnpj: "49.904.720/0001-70",
};

function addDaysIso(dateStr, days) {
  const d = new Date(dateStr + "T00:00:00Z");
  if (Number.isNaN(d.getTime())) return null;
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function round2(v) {
  return Math.round((Number(v) || 0) * 100) / 100;
}

async function contractInvoiceData(req, params) {
  const c = await qOne("SELECT * FROM contracts WHERE id = ?", params.id);
  if (!c) throw new HttpErr(404, "Contrato não encontrado");
  const cl = c.client_id ? await qOne("SELECT * FROM clients WHERE id = ?", c.client_id) : null;
  const p = c.proposal_id ? await qOne("SELECT * FROM proposals WHERE id = ?", c.proposal_id) : null;
  const contract = normContract(c);
  const value = Number(c.contract_value) || 0;
  const half = round2(value / 2);
  const competence_date = p ? p.start_date || null : null;
  const requires_nfse = competence_date ? competence_date >= "2027-01-01" : false;
  const signDate = (c.signed_at || c.created_at || "").slice(0, 10) || null;
  const items = parseMaybe(c.items) || [];
  const service_description = items
    .map((it) => {
      const name = it.product || it.name || it.description || "Serviço";
      const qty = it.days ?? it.quantity ?? 1;
      return qty > 1 ? qty + "x " + name : String(name);
    })
    .filter(Boolean)
    .join("; ");
  const legal_note = requires_nfse
    ? "A partir de 01/01/2027 a locação de bens móveis exige documento fiscal eletrônico (LC 214/2025, art. 60, código 99.04.01) — emitir NFS-e com a competência do evento."
    : "Locação de bens móveis não sujeita a ISS (STF, Súmula Vinculante 31): não há NFS-e; a fatura acompanhada do contrato é o documento de cobrança e comprovação.";
  return {
    contract,
    client: cl
      ? { id: cl.id, name: cl.nome_fantasia || cl.razao_social, razao_social: cl.razao_social, cnpj: cl.cnpj, address: cl.address, email: cl.email }
      : null,
    value,
    parcels: [
      { n: 1, value: half, due: signDate },
      { n: 2, value: round2(value - half), due: competence_date ? addDaysIso(competence_date, -1) : null },
    ],
    bank: BANK_ACCOUNT,
    competence_date,
    nbs: "111019000",
    fiscal_code_2027: "99.04.01",
    requires_nfse,
    service_description,
    legal_note,
  };
}

// ---------------------------------------------------------------- settings
async function listSettings() {
  const all = await getAllSettings();
  // Hashes de senha nunca voltam pela API.
  for (const k of Object.keys(all)) {
    if (/^user_.+_password$/.test(k)) delete all[k];
  }
  return all;
}

async function updateSetting(req) {
  const b = await bodyJson(req);
  if (!b.key || !/^[A-Za-z0-9_]+$/.test(b.key)) throw new HttpErr(400, "key inválida");
  if (b.value === undefined) throw new HttpErr(400, "Informe value");
  let value = typeof b.value === "string" ? b.value : JSON.stringify(b.value);
  // Senha enviada em texto claro é convertida para sha256 hex na gravação;
  // hash de 64 hex já pronto é aceito como está.
  if (/^user_.+_password$/.test(b.key) && !/^[0-9a-f]{64}$/i.test(value)) {
    value = await sha256hex(value);
  }
  await qRun("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)", b.key, value);
  return { ok: true, key: b.key };
}

// ---------------------------------------------------------------- admin / upload
// NÃO HÁ MIGRAÇÃO: o sistema começa do zero e a base de clientes vem da
// sincronização com o Asaas (POST /api/sync/asaas). Não existe endpoint de
// seed — POST /admin/seed foi removido (retorna 404 como rota inexistente).
async function counts(req) {
  checkAdminToken(req, "x-admin-token");
  const out = {};
  for (const t of ["clients", "proposals", "contracts", "invoices", "payments", "expenses", "settlements"]) {
    const r = await qOne("SELECT COUNT(*) AS c FROM " + t);
    out[t] = r.c;
  }
  return out;
}

async function upload(req) {
  checkAdminToken(req, "x-upload-token");
  const b = await bodyJson(req);
  const b64 = b.content_base64 || b.b64;
  if (typeof b.key !== "string" || !b.key.startsWith("app/") || typeof b64 !== "string") {
    throw new HttpErr(400, "Informe key (começando com app/) e content_base64");
  }
  const bytes = b64ToBytes(b64);
  await globalThis.CRM_KV.put(b.key, bytes);
  return { ok: true, key: b.key, bytes: bytes.length };
}

// ---------------------------------------------------------------- frontend (KV)
const MIME = {
  js: "text/javascript; charset=utf-8",
  mjs: "text/javascript; charset=utf-8",
  css: "text/css; charset=utf-8",
  json: "application/json; charset=utf-8",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  svg: "image/svg+xml",
  ico: "image/x-icon",
  pdf: "application/pdf",
  html: "text/html; charset=utf-8",
};

async function serveFrontend(req, url) {
  let key = "app/index.html";
  let type = "text/html; charset=utf-8";
  if (url.pathname !== "/" && url.pathname.startsWith("/app/")) {
    key = url.pathname.slice(1);
    const ext = key.split(".").pop().toLowerCase();
    type = MIME[ext] || "application/octet-stream";
  }
  let data = await globalThis.CRM_KV.get(key, "arrayBuffer");
  if (data === null && key !== "app/index.html") {
    // SPA fallback: qualquer asset inexistente volta para o index.
    data = await globalThis.CRM_KV.get("app/index.html", "arrayBuffer");
    type = "text/html; charset=utf-8";
  }
  if (data === null) {
    return j({ error: "Frontend não publicado — faça upload de app/index.html via POST /upload" }, 404);
  }
  return new Response(data, { headers: { "Content-Type": type, "Cache-Control": "public, max-age=300" } });
}

// ---------------------------------------------------------------- router
function match(path, pattern) {
  const a = path.split("/").filter(Boolean);
  const b = pattern.split("/").filter(Boolean);
  if (a.length !== b.length) return null;
  const params = {};
  for (let i = 0; i < b.length; i++) {
    if (b[i].startsWith(":")) params[b[i].slice(1)] = decodeURIComponent(a[i]);
    else if (a[i] !== b[i]) return null;
  }
  return params;
}

// [método, padrão, exige Bearer, handler]
const ROUTES = [
  ["GET", "/api/health", false, async () => ({ ok: true })],
  ["POST", "/api/auth/login", false, login],
  ["GET", "/api/dashboard", true, dashboard],
  ["GET", "/api/clients", true, listClients],
  ["POST", "/api/clients", true, createClient],
  ["GET", "/api/clients/:id", true, getClient],
  ["PUT", "/api/clients/:id", true, updateClient],
  ["DELETE", "/api/clients/:id", true, deleteClient],
  ["POST", "/api/clients/:id/sync-asaas", true, syncClientAsaas],
  ["GET", "/api/cnpj/:cnpj", true, lookupCnpj],
  ["GET", "/api/proposals", true, listProposals],
  ["POST", "/api/proposals", true, createProposal],
  ["GET", "/api/proposals/:id", true, getProposal],
  ["PUT", "/api/proposals/:id", true, updateProposal],
  ["DELETE", "/api/proposals/:id", true, deleteProposal],
  ["GET", "/api/proposals/:id/pdf", true, proposalPdf],
  ["POST", "/api/proposals/:id/send-email", true, sendProposalEmail],
  ["GET", "/api/proposals/:id/public-link", true, getPublicLink],
  ["POST", "/api/proposals/:id/public-link/regenerate", true, regeneratePublicLink],
  ["GET", "/api/contracts", true, listContracts],
  ["POST", "/api/contracts", true, createContract],
  ["GET", "/api/contracts/:id", true, getContract],
  ["PUT", "/api/contracts/:id", true, updateContract],
  ["DELETE", "/api/contracts/:id", true, deleteContract],
  ["GET", "/api/contracts/:id/pdf", true, contractPdf],
  ["GET", "/api/contracts/:id/preview", true, contractPreview],
  ["POST", "/api/contracts/:id/send-signature", true, sendSignature],
  ["GET", "/api/contracts/:id/signature-status", true, signatureStatus],
  ["POST", "/api/contracts/:id/signature-link", true, signatureLink],
  ["POST", "/api/webhooks/autentique", false, webhookAutentique],
  ["POST", "/api/webhooks/asaas", false, webhookAsaas],
  ["GET", "/api/contracts/:id/signed-pdf", true, signedPdf],
  ["GET", "/api/contracts/:id/invoice-data", true, contractInvoiceData],
  ["GET", "/api/fiscal-documents", true, listFiscalDocuments],
  ["POST", "/api/fiscal-documents", true, createFiscalDocument],
  ["GET", "/api/fiscal-documents/:id", true, getFiscalDocument],
  ["PUT", "/api/fiscal-documents/:id", true, updateFiscalDocument],
  ["DELETE", "/api/fiscal-documents/:id", true, deleteFiscalDocument],
  ["GET", "/api/invoices", true, listInvoices],
  ["POST", "/api/invoices", true, createInvoice],
  ["PUT", "/api/invoices/:id", true, updateInvoice],
  ["GET", "/api/payments", true, listPayments],
  ["GET", "/api/expenses", true, listExpenses],
  ["POST", "/api/expenses", true, createExpense],
  ["DELETE", "/api/expenses/:id", true, deleteExpense],
  ["POST", "/api/sync/asaas", true, syncAsaas],
  ["POST", "/api/settlements/preview", true, settlementPreview],
  ["POST", "/api/settlements", true, createSettlement],
  ["POST", "/api/settlements/:id/close", true, closeSettlement],
  ["GET", "/api/settlements", true, listSettlements],
  ["GET", "/api/settlements/:id", true, getSettlement],
  ["GET", "/api/settings", true, listSettings],
  ["PUT", "/api/settings", true, updateSetting],
  ["GET", "/admin/counts", false, counts],
  ["POST", "/admin/sync-asaas-customers", false, syncAsaasCustomersAdmin],
  ["POST", "/upload", false, upload],
];

async function handle(request) {
  const url = new URL(request.url);
  const path = url.pathname;
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders(request, url) });
  }
  try {
    if (path === "/public/desenho-tecnico-hypertalk.jpg" && request.method === "GET") {
      return withCors(await publicTechImage(), request, url);
    }
    if (path.startsWith("/p/")) {
      if (request.method === "POST") {
        var mAp = match(path, "/p/:token/approve");
        if (mAp) return withCors(j(await approvePublicProposal(request, mAp)), request, url);
      }
      if (request.method === "GET") {
        var mPdf = match(path, "/p/:token/pdf");
        if (mPdf) return withCors(await publicProposalPdf(request, mPdf), request, url);
        var mPage = match(path, "/p/:token");
        if (mPage) return withCors(await publicProposalPage(request, mPage, url), request, url);
      }
      return withCors(j({ error: "Proposta não encontrada" }, 404), request, url);
    }
    if (path.startsWith("/api/") || path.startsWith("/admin/") || path === "/upload") {
      for (const [method, pattern, needAuth, fn] of ROUTES) {
        if (method !== request.method) continue;
        const params = match(path, pattern);
        if (!params) continue;
        if (needAuth) {
          const user = await authUser(request);
          if (!user) return withCors(j({ error: "Não autenticado — faça login" }, 401), request, url);
        }
        const res = await fn(request, params, url);
        return withCors(res instanceof Response ? res : j(res), request, url);
      }
      return withCors(j({ error: "Rota não encontrada: " + request.method + " " + path }, 404), request, url);
    }
    return withCors(await serveFrontend(request, url), request, url);
  } catch (e) {
    const status = e && e.status ? e.status : 500;
    return withCors(j({ error: (e && e.message) || "Erro interno" }, status), request, url);
  }
}

export default {
  async fetch(request, env, ctx) {
    globalThis.DB = env.DB;
    globalThis.CRM_KV = env.CRM_KV;
    globalThis.ADMIN_TOKEN = env.ADMIN_TOKEN;
    globalThis.ASAAS_API_KEY = env.ASAAS_API_KEY;
    globalThis.AUTENTIQUE_API_KEY = env.AUTENTIQUE_API_KEY;
    globalThis.WEBHOOK_SECRET = env.WEBHOOK_SECRET;
    globalThis.SEB = env.SEB;
    return handle(request);
  },
};
