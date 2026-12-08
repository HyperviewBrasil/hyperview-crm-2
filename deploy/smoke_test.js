// Smoke test do HyperCRM 2.0 Worker (deploy/worker.js) com D1/KV stubados.
//
// D1 real em memória via node:sqlite (Node >= 24): aplica deploy/schema.sql
// + as colunas/tabelas da revisão fiscal (contracts.tax_value,
// fiscal_documents). O Worker é carregado com require() após definir os
// globais (DB, CRM_KV, ADMIN_TOKEN, addEventListener) e exercitado via
// Request/Response como no runtime do Cloudflare.
//
// Uso: node deploy/smoke_test.js
// Saída: PASS/FAIL por caso + resumo; exit 1 se algum caso falhar.
"use strict";

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { DatabaseSync } = require("node:sqlite");

const BASE = path.dirname(path.dirname(path.resolve(__filename)));
const DEPLOY = path.join(BASE, "deploy");

// ---------------------------------------------------------------- D1 stub
const db = new DatabaseSync(":memory:");
db.exec(fs.readFileSync(path.join(DEPLOY, "schema.sql"), "utf-8"));
// Colunas/tabelas da revisão fiscal (o schema D1 é atualizado em paralelo;
// aqui o smoke aplica o mesmo estado esperado pelo Worker, de forma
// tolerante caso o schema.sql já as contenha).
try { db.exec("ALTER TABLE contracts ADD COLUMN tax_value REAL"); } catch (e) { /* já existe */ }
try { db.exec("ALTER TABLE contracts ADD COLUMN signature_state TEXT"); } catch (e) { /* já existe */ }
try { db.exec("ALTER TABLE clients ADD COLUMN deleted_at TEXT"); } catch (e) { /* já existe */ }
db.exec(`CREATE TABLE IF NOT EXISTS fiscal_documents (
  id TEXT PRIMARY KEY, contract_id TEXT, type TEXT, number TEXT,
  access_key TEXT, portal_url TEXT, competence_date TEXT, value REAL,
  taker_name TEXT, taker_cnpj TEXT, status TEXT, issued_at TEXT
)`);

function wrapStmt(stmt) {
  return {
    bind(...params) {
      return {
        all: async () => ({ results: stmt.all(...params) }),
        first: async () => stmt.get(...params) ?? null,
        run: async () => { stmt.run(...params); return { success: true }; },
      };
    },
  };
}
globalThis.DB = {
  prepare: (sql) => wrapStmt(db.prepare(sql)),
  batch: async (stmts) => { for (const s of stmts) await s.run(); return []; },
};

// ---------------------------------------------------------------- KV stub
const kvStore = new Map();
globalThis.CRM_KV = {
  put: async (k, v) => { kvStore.set(k, Buffer.isBuffer(v) ? v : Buffer.from(v)); },
  get: async (k, type) => {
    const v = kvStore.get(k);
    if (v === undefined) return null;
    if (type === "arrayBuffer") return v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength);
    if (type === "text") return v.toString("utf-8");
    return v;
  },
};

globalThis.ADMIN_TOKEN = "test-admin-token";
let fetchHandler = null; // definido após o dynamic import do Worker (ES module)

// Senha do usuário de teste (sha256 hex, como settings user_daniel_password).
const pwHash = crypto.createHash("sha256").update("senha123").digest("hex");
db.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)").run("user_daniel_password", pwHash);
db.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)").run("tax_rate_suggestion", "6");

// Carrega o Worker construído (ES module) via dynamic import de cópia .mjs.
const { pathToFileURL } = require("url");

// ---------------------------------------------------------------- helpers
async function call(method, p, { token, admin, body, headers } = {}) {
  const hdrs = { "Content-Type": "application/json", ...(headers || {}) };
  if (token) hdrs.Authorization = "Bearer " + token;
  if (admin) hdrs["x-admin-token"] = "test-admin-token";
  const req = new Request("https://crm.test" + p, {
    method,
    headers: hdrs,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let resp;
  await fetchHandler({ request: req, respondWith: (r) => { resp = r; } });
  resp = await resp;
  const text = await resp.text();
  let json = null;
  try { json = JSON.parse(text); } catch (e) { /* não-JSON (ex.: PDF) */ }
  const respHeaders = {};
  resp.headers.forEach((v, k) => { respHeaders[k] = v; });
  return { status: resp.status, json, text, headers: respHeaders };
}

let pass = 0, fail = 0;
const results = [];
function check(name, cond, extra) {
  if (cond) { pass++; results.push("PASS  " + name); }
  else { fail++; results.push("FAIL  " + name + (extra ? " — " + extra : "")); }
}

/* Texto visível de um PDF: junta os literais (...) do stream, decodificando
 * escapes octais — reconstrói o texto mesmo quando o parágrafo quebra de
 * linha no meio de uma frase. */
function pdfVisibleText(t) {
  const parts = [];
  const re = /\((?:\\.|[^()\\])*\)/g;
  let m;
  while ((m = re.exec(t)) !== null) {
    let s = m[0].slice(1, -1);
    s = s.replace(/\\([0-7]{1,3})/g, (_, o) => String.fromCharCode(parseInt(o, 8)));
    s = s.replace(/\\([()\\])/g, "$1");
    parts.push(s);
  }
  return parts.join(" ");
}
function eq(a, b) { return JSON.stringify(a) === JSON.stringify(b); }

(async () => {
  // --- carrega o Worker (ES module) e adapta o handler para o formato do teste
  const testMjs = path.join(DEPLOY, "worker.test.mjs");
  fs.copyFileSync(path.join(DEPLOY, "worker.js"), testMjs);
  const mod = await import(pathToFileURL(testMjs).href);
  if (!mod.default || typeof mod.default.fetch !== "function") { console.error("FATAL: worker sem export default fetch"); process.exit(1); }
  const testEnv = { DB: globalThis.DB, CRM_KV: globalThis.CRM_KV, ADMIN_TOKEN: "test-admin-token", ASAAS_API_KEY: undefined, AUTENTIQUE_API_KEY: undefined };
  fetchHandler = async (event) => { const r = await mod.default.fetch(event.request, testEnv, {}); event.respondWith(r); };

  // --- auth
  const login = await call("POST", "/api/auth/login", { body: { user: "daniel", password: "senha123" } });
  check("login 200 + token", login.status === 200 && typeof login.json.token === "string", login.status + " " + login.text.slice(0, 120));
  const token = login.json.token;
  const noAuth = await call("GET", "/api/dashboard");
  check("dashboard sem token → 401", noAuth.status === 401);

  // --- base: cliente + 2 propostas (2026 e 2027) + 2 contratos Concluído
  const cl = await call("POST", "/api/clients", { token, body: { razao_social: "Teste SA", cnpj: "12345678000199", email: "t@teste.com", address: "Rua A, 1 - São Paulo/SP" } });
  check("cria cliente 201", cl.status === 201, cl.status + " " + cl.text.slice(0, 120));
  const clientId = cl.json.id;

  const p26 = await call("POST", "/api/proposals", { token, body: { client_id: clientId, start_date: "2026-12-20", end_date: "2026-12-21", items: [{ product: "HyperTalk", days: 2, daily_rate: 12900 }], total_value: 25800 } });
  const p27 = await call("POST", "/api/proposals", { token, body: { client_id: clientId, start_date: "2027-01-10", end_date: "2027-01-11", items: [{ product: "HyperTalk", days: 2, daily_rate: 12900 }], total_value: 25800 } });
  check("propostas criadas", p26.status === 201 && p27.status === 201);

  // --- PDF da proposta (template aprovado em 08/12/2026, 3 páginas:
  // --- cabeçalho clean, card do cliente, projeto, itens + resumo,
  // --- pagamento 50/50, anexo com a imagem do desenho técnico do KV
  // --- (ou o desenho vetorial quando o KV não tem a imagem))
  const pdfP = await call("GET", "/api/proposals/" + p26.json.id + "/pdf", { token });
  check("PDF proposta 200 + %PDF", pdfP.status === 200 && pdfP.text.indexOf("%PDF-1.4") === 0, pdfP.status + " " + pdfP.text.slice(0, 60));
  check("PDF proposta traz o código", pdfP.text.indexOf(p26.json.code) !== -1, p26.json.code);
  check("PDF proposta traz cabeçalho clean (PROPOSTA COMERCIAL)", pdfP.text.indexOf("PROPOSTA COMERCIAL") !== -1);
  check("PDF proposta traz card do cliente", pdfVisibleText(pdfP.text).indexOf("DADOS DO CONTRATANTE") !== -1);
  check("PDF proposta traz total R$ 25.800,00", pdfP.text.indexOf("25.800,00") !== -1);
  check("PDF proposta traz HyperTalk", pdfP.text.indexOf("HyperTalk") !== -1);
  check("PDF proposta traz 50% reserva R$ 12.900,00", pdfP.text.indexOf("12.900,00") !== -1);
  check("PDF proposta traz texto padrão de pagamento", pdfVisibleText(pdfP.text).indexOf("sinal para reserva da data") !== -1);
  check("PDF proposta traz cabeçalho corrido nas páginas seguintes", pdfVisibleText(pdfP.text).indexOf("Hyperview Marketing e Eventos") !== -1 && pdfVisibleText(pdfP.text).indexOf(p26.json.code) !== -1);
  check("PDF proposta tem 3 páginas", /Página 3 de 3/.test(pdfVisibleText(pdfP.text)));
  check("PDF proposta sem dados bancários", pdfP.text.indexOf("DADOS BANC") === -1 && pdfP.text.indexOf("6637857-1") === -1 && pdfP.text.indexOf("conta corrente") === -1);
  check("PDF proposta sem stablecoins", pdfP.text.indexOf("stablecoin") === -1);
  check("PDF proposta sem aceite", pdfP.text.indexOf("ACEITE") === -1 && pdfP.text.indexOf("aceite") === -1);
  check("PDF proposta sem placeholders {{", pdfP.text.indexOf("{{") === -1);
  check("PDF proposta traz especificações 200W e 179 cm", pdfP.text.indexOf("200W") !== -1 && pdfP.text.indexOf("179 cm") !== -1);
  check("PDF proposta traz unifilas do contratante", pdfVisibleText(pdfP.text).indexOf("por conta do contratante") !== -1 && pdfP.text.indexOf("responsabilidade do locador") === -1);
  check("PDF proposta sem imagem no KV usa o desenho vetorial", pdfP.text.indexOf("DESENHO") !== -1 && pdfP.text.indexOf("190 cm") !== -1 && pdfP.text.indexOf("/DCTDecode") === -1);
  // --- anexo com a imagem oficial quando o KV tem o JPEG
  const techJpg = fs.readFileSync(path.join(BASE, "..", "your_files", "template-proposta-crm-2", ".src", "media", "desenho-tecnico-hypertalk.jpg"));
  kvStore.set("app/desenho-tecnico-hypertalk.jpg", techJpg);
  const pdfImg = await call("GET", "/api/proposals/" + p26.json.id + "/pdf", { token });
  check("PDF proposta com imagem no KV embute o JPEG", pdfImg.text.indexOf("/DCTDecode") !== -1 && pdfImg.text.indexOf("/Subtype /Image") !== -1);
  check("PDF proposta com imagem tem 3 páginas", /Página 3 de 3/.test(pdfVisibleText(pdfImg.text)));
  check("PDF proposta com imagem não usa o desenho vetorial", pdfImg.text.indexOf("190 cm") === -1);
  kvStore.delete("app/desenho-tecnico-hypertalk.jpg");
  const pdfP404 = await call("GET", "/api/proposals/id-inexistente/pdf", { token });
  check("PDF proposta inexistente → 404", pdfP404.status === 404);
  const pdfPNoAuth = await call("GET", "/api/proposals/" + p26.json.id + "/pdf");
  check("PDF proposta sem token → 401", pdfPNoAuth.status === 401);

  // --- envio da proposta por e-mail (POST /api/proposals/:id/send-email)
  // Sem o binding SEB, o endpoint responde 503 claro (nada é enviado).
  const sebMissing = await call("POST", "/api/proposals/" + p26.json.id + "/send-email", { token, body: { to: "cliente@teste.com" } });
  check("send-email sem binding SEB → 503", sebMissing.status === 503 && /não configurado/i.test(sebMissing.text || ""), sebMissing.status + " " + sebMissing.text.slice(0, 120));
  // Mock do binding send_email (API estruturada): registra a mensagem.
  const sebSent = [];
  testEnv.SEB = { send: async (m) => { sebSent.push(m); return { messageId: "test-msg-1" }; } };
  const sebBad = await call("POST", "/api/proposals/" + p26.json.id + "/send-email", { token, body: { to: "nao-e-email" } });
  check("send-email com e-mail inválido → 400", sebBad.status === 400, sebBad.status + "");
  const seb404 = await call("POST", "/api/proposals/id-inexistente/send-email", { token, body: { to: "cliente@teste.com" } });
  check("send-email proposta inexistente → 404", seb404.status === 404, seb404.status + "");
  const sebNoAuth = await call("POST", "/api/proposals/" + p26.json.id + "/send-email", { body: { to: "cliente@teste.com" } });
  check("send-email sem token → 401", sebNoAuth.status === 401, sebNoAuth.status + "");
  const sebOk = await call("POST", "/api/proposals/" + p26.json.id + "/send-email", { token, body: { to: "cliente@teste.com", subject: "Proposta Teste", message: "Segue a proposta." } });
  check("send-email com SEB → 200 + message_id", sebOk.status === 200 && sebOk.json && sebOk.json.message_id === "test-msg-1", sebOk.status + " " + sebOk.text.slice(0, 160));
  const sent = sebSent[0] || {};
  check("send-email usa o destinatário e o assunto", sent.to === "cliente@teste.com" && typeof sent.subject === "string" && sent.subject.indexOf("Proposta Teste") !== -1, JSON.stringify(sent.subject));
  const att = (sent.attachments || [])[0] || {};
  const attPdf = att.content ? Buffer.from(att.content, "base64") : Buffer.alloc(0);
  check("send-email anexa o PDF da proposta", att.filename && att.filename.endsWith(".pdf") && att.type === "application/pdf" && attPdf.slice(0, 4).toString() === "%PDF", att.filename + " / " + attPdf.length + " bytes");
  check("send-email inclui o resumo 50/50 no corpo", typeof sent.text === "string" && sent.text.indexOf("50%") !== -1 && sent.text.indexOf("25.800,00") !== -1, (sent.text || "").slice(0, 120));
  testEnv.SEB = undefined;

  // --- arquivar proposta (DELETE → status Arquivado, já existia no Worker)
  const pArc = await call("POST", "/api/proposals", { token, body: { client_id: clientId, start_date: "2027-02-01", end_date: "2027-02-01", items: [{ product: "HyperBox", days: 1, daily_rate: 4500 }], total_value: 4500 } });
  check("proposta para arquivar criada", pArc.status === 201, pArc.status + "");
  const delArc = await call("DELETE", "/api/proposals/" + pArc.json.id, { token });
  check("DELETE proposta → Arquivado", delArc.status === 200 && delArc.json && delArc.json.status === "Arquivado", delArc.status + " " + delArc.text.slice(0, 120));
  const getArc = await call("GET", "/api/proposals/" + pArc.json.id, { token });
  check("proposta arquivada lê status Arquivado", getArc.status === 200 && getArc.json && getArc.json.status === "Arquivado", getArc.status + "");

  // --- link público da proposta (GET /p/:token, /p/:token/pdf, /api/.../public-link)
  const pPub = await call("POST", "/api/proposals", { token, body: { client_id: clientId, start_date: "2027-03-10", end_date: "2027-03-11", items: [{ product: "HyperTalk", days: 2, daily_rate: 12900 }], total_value: 25800 } });
  check("proposta para link público criada", pPub.status === 201, pPub.status + "");
  check("proposta criada já traz public_token", pPub.json && /^[0-9a-f]{32}$/.test(pPub.json.public_token || ""), String(pPub.json && pPub.json.public_token));
  // Backfill: proposta antiga sem token ganha um ao pedir o link.
  db.prepare("UPDATE proposals SET public_token = NULL WHERE id = ?").run(pPub.json.id);
  const pubNoAuth = await call("GET", "/api/proposals/" + pPub.json.id + "/public-link");
  check("public-link sem token → 401", pubNoAuth.status === 401);
  const pub404 = await call("GET", "/api/proposals/id-inexistente/public-link", { token });
  check("public-link proposta inexistente → 404", pub404.status === 404);
  const pub = await call("GET", "/api/proposals/" + pPub.json.id + "/public-link", { token });
  check("public-link 200 + url/pdf_url", pub.status === 200 && pub.json && typeof pub.json.url === "string" && pub.json.url.indexOf("/p/") !== -1 && typeof pub.json.pdf_url === "string" && pub.json.pdf_url.indexOf("/pdf") !== -1, pub.status + " " + pub.text.slice(0, 160));
  const pubToken = pub.json.url.split("/p/")[1];
  check("public-link token tem 32 hex (backfill)", /^[0-9a-f]{32}$/.test(pubToken || ""), pubToken);
  const pubPage = await call("GET", "/p/" + pubToken);
  check("página pública sem auth → 200 + código da proposta", pubPage.status === 200 && pubPage.text.indexOf(pPub.json.code) !== -1, pubPage.status + " " + pubPage.text.slice(0, 120));
  check("página pública traz cliente e total", pubPage.text.indexOf("Teste SA") !== -1 && pubPage.text.indexOf("25.800,00") !== -1);
  check("página pública traz pagamento 50/50", pubPage.text.indexOf("50%") !== -1);
  check("página pública traz unifilas do contratante", pubPage.text.indexOf("contratante") !== -1);
  check("página pública sem dados bancários", pubPage.text.indexOf("6637857-1") === -1 && pubPage.text.indexOf("DADOS BANC") === -1);
  // Página pública espelha o template do PDF (§10): seções na mesma ordem.
  const secOrder = ["PROPOSTA COMERCIAL", "DADOS DO CONTRATANTE", "SOBRE O PROJETO", "DETALHES DO INVESTIMENTO", "VALOR TOTAL", "CONDIÇÕES DE PAGAMENTO", "ANEXO — DESENHO TÉCNICO", "ESPECIFICAÇÕES TÉCNICAS", "OBSERVAÇÕES IMPORTANTES"];
  let secOk = true, lastIdx = -1;
  for (const s of secOrder) { const i = pubPage.text.indexOf(s); if (i === -1 || i < lastIdx) { secOk = false; break; } lastIdx = i; }
  check("página pública tem as seções do template na ordem do PDF", secOk);
  check("página pública traz cabeçalho clean (código + data + empresa)", pubPage.text.indexOf("CÓDIGO " + pPub.json.code) !== -1 && pubPage.text.indexOf("HYPERVIEW MARKETING E EVENTOS") !== -1 && pubPage.text.indexOf("CNPJ 49.904.720/0001-70") !== -1);
  check("página pública traz card do cliente (nome/CNPJ/A/C)", pubPage.text.indexOf("NOME / RAZÃO SOCIAL") !== -1 && pubPage.text.indexOf("12.345.678/0001-99") !== -1 && pubPage.text.indexOf("A/C — CONTATO") !== -1);
  check("página pública traz item da proposta (sem undefined)", pubPage.text.indexOf("HyperTalk") !== -1 && pubPage.text.indexOf("undefined") === -1, pubPage.text.slice(0, 300));
  check("página pública traz pagamento 50/50 com texto padrão", pubPage.text.indexOf("a título de sinal para reserva da data") !== -1 && pubPage.text.indexOf("Formas de pagamento:") !== -1);
  check("página pública traz validade", pubPage.text.indexOf("Validade: a combinar com a Hyperview.") !== -1);
  check("página pública traz especificações do HyperTalk", pubPage.text.indexOf("Ø 100 cm") !== -1 && pubPage.text.indexOf("200W") !== -1 && pubPage.text.indexOf("140 cm") !== -1);
  check("página pública tem Baixar PDF no topo e no fim", pubPage.text.split("Baixar PDF da proposta").length - 1 >= 2);
  check("página pública sem imagem no KV mostra nota (sem <img>)", pubPage.text.indexOf("Desenho técnico de instalação disponível no PDF") !== -1 && pubPage.text.indexOf("/public/desenho-tecnico-hypertalk.jpg") === -1);
  // Imagem do desenho: rota pública serve o JPEG do KV; sem ele, 404.
  const techJpgPub = fs.readFileSync(path.join(BASE, "..", "your_files", "template-proposta-crm-2", ".src", "media", "desenho-tecnico-hypertalk.jpg"));
  kvStore.set("app/desenho-tecnico-hypertalk.jpg", techJpgPub);
  const pubPageImg = await call("GET", "/p/" + pubToken);
  check("página pública com imagem no KV traz <img> do desenho", pubPageImg.text.indexOf("<img src=\"/public/desenho-tecnico-hypertalk.jpg\"") !== -1);
  const pubImg = await call("GET", "/public/desenho-tecnico-hypertalk.jpg");
  check("rota pública da imagem → 200 + image/jpeg + JPEG grande", pubImg.status === 200 && pubImg.headers && pubImg.headers["content-type"] === "image/jpeg" && pubImg.text.length > 100000, pubImg.status + " " + (pubImg.headers && pubImg.headers["content-type"]) + " len=" + pubImg.text.length);
  kvStore.delete("app/desenho-tecnico-hypertalk.jpg");
  const pubImg404 = await call("GET", "/public/desenho-tecnico-hypertalk.jpg");
  check("rota pública da imagem sem o arquivo no KV → 404", pubImg404.status === 404);
  const pubPdf = await call("GET", "/p/" + pubToken + "/pdf");
  check("PDF público sem auth → 200 + %PDF", pubPdf.status === 200 && pubPdf.text.indexOf("%PDF-1.4") === 0, pubPdf.status + " " + pubPdf.text.slice(0, 60));
  const pubBad = await call("GET", "/p/00000000000000000000000000000000");
  check("página pública token inválido → 404", pubBad.status === 404);
  const pubBadPdf = await call("GET", "/p/00000000000000000000000000000000/pdf");
  check("PDF público token inválido → 404", pubBadPdf.status === 404);
  const regenNoAuth = await call("POST", "/api/proposals/" + pPub.json.id + "/public-link/regenerate");
  check("regenerate sem token → 401", regenNoAuth.status === 401);
  const regen404 = await call("POST", "/api/proposals/id-inexistente/public-link/regenerate", { token });
  check("regenerate proposta inexistente → 404", regen404.status === 404);
  const regen = await call("POST", "/api/proposals/" + pPub.json.id + "/public-link/regenerate", { token });
  check("regenerate 200 + url nova", regen.status === 200 && regen.json && typeof regen.json.url === "string" && regen.json.url !== pub.json.url, regen.status + " " + regen.text.slice(0, 120));
  const newToken = regen.json.url.split("/p/")[1];
  const pubOld = await call("GET", "/p/" + pubToken);
  check("token antigo após regenerate → 404", pubOld.status === 404);
  const pubNew = await call("GET", "/p/" + newToken);
  check("token novo após regenerate → 200", pubNew.status === 200 && pubNew.text.indexOf(pPub.json.code) !== -1, pubNew.status + "");
  const delPub = await call("DELETE", "/api/proposals/" + pPub.json.id, { token });
  check("arquiva proposta do link público", delPub.status === 200);
  const pubArcPage = await call("GET", "/p/" + newToken);
  check("página pública de arquivada → 404", pubArcPage.status === 404);
  const pubArcPdf = await call("GET", "/p/" + newToken + "/pdf");
  check("PDF público de arquivada → 404", pubArcPdf.status === 404);

  // --- menu Compartilhar + botão Aprovar na página pública (POST /p/:token/approve)
  const pAp = await call("POST", "/api/proposals", { token, body: { client_id: clientId, start_date: "2027-04-10", end_date: "2027-04-11", items: [{ product: "HyperTalk", days: 2, daily_rate: 12900 }], total_value: 25800 } });
  check("proposta para aprovar criada", pAp.status === 201, pAp.status + "");
  const pubAp = await call("GET", "/api/proposals/" + pAp.json.id + "/public-link", { token });
  const apToken = pubAp.json.url.split("/p/")[1];
  const apPage = await call("GET", "/p/" + apToken);
  check("página pública tem menu Compartilhar (WhatsApp/E-mail/Copiar link)", apPage.text.indexOf("Compartilhar") !== -1 && apPage.text.indexOf("wa.me/?text=") !== -1 && apPage.text.indexOf("mailto:?subject=") !== -1 && apPage.text.indexOf("Copiar link") !== -1, apPage.text.slice(0, 200));
  check("menu Compartilhar traz wa.me com o link público", apPage.text.indexOf(encodeURIComponent(pubAp.json.url)) !== -1, "");
  check("menu Compartilhar traz mailto com assunto da proposta", apPage.text.indexOf(encodeURIComponent("Proposta Comercial " + pAp.json.code)) !== -1, "");
  check("página pública tem botão Aprovar proposta", apPage.text.indexOf("Aprovar proposta") !== -1 && apPage.text.indexOf("id=\"approveBtn\"") !== -1);
  const apBad = await call("POST", "/p/00000000000000000000000000000000/approve");
  check("aprovar token inválido → 404", apBad.status === 404, apBad.status + "");
  const ap1 = await call("POST", "/p/" + apToken + "/approve");
  check("aprovar Enviado → 200 + status Aprovado", ap1.status === 200 && ap1.json && ap1.json.ok === true && ap1.json.status === "Aprovado" && ap1.json.already === false, ap1.status + " " + ap1.text.slice(0, 120));
  const apGet = await call("GET", "/api/proposals/" + pAp.json.id, { token });
  check("proposta aprovada lê status Aprovado no CRM", apGet.status === 200 && apGet.json && apGet.json.status === "Aprovado", apGet.status + " " + apGet.text.slice(0, 120));
  const ap2 = await call("POST", "/p/" + apToken + "/approve");
  check("aprovar de novo → 200 idempotente (already)", ap2.status === 200 && ap2.json && ap2.json.already === true && ap2.json.status === "Aprovado", ap2.status + " " + ap2.text.slice(0, 120));
  const apPageOk = await call("GET", "/p/" + apToken);
  check("página de proposta aprovada mostra estado aprovado", apPageOk.text.indexOf("Proposta aprovada") !== -1 && apPageOk.text.indexOf("id=\"approveBtn\"") === -1, "");
  // Rascunho → 409; Arquivada → 409.
  const pDr = await call("POST", "/api/proposals", { token, body: { client_id: clientId, start_date: "2027-05-01", end_date: "2027-05-01", status: "Rascunho", items: [{ product: "HyperBox", days: 1, daily_rate: 4500 }], total_value: 4500 } });
  check("proposta Rascunho criada", pDr.status === 201, pDr.status + "");
  const pubDr = await call("GET", "/api/proposals/" + pDr.json.id + "/public-link", { token });
  const drToken = pubDr.json.url.split("/p/")[1];
  const apDr = await call("POST", "/p/" + drToken + "/approve");
  check("aprovar Rascunho → 409", apDr.status === 409, apDr.status + " " + apDr.text.slice(0, 120));
  await call("DELETE", "/api/proposals/" + pDr.json.id, { token });
  const apDrArc = await call("POST", "/p/" + drToken + "/approve");
  check("aprovar Arquivada → 409", apDrArc.status === 409, apDrArc.status + " " + apDrArc.text.slice(0, 120));

  const c1 = await call("POST", "/api/contracts", { token, body: { client_id: clientId, proposal_id: p26.json.id, contract_value: 25800, tax_value: 900, status: "Concluído", items: [{ product: "HyperTalk", days: 2, daily_rate: 12900 }] } });
  const c2 = await call("POST", "/api/contracts", { token, body: { client_id: clientId, proposal_id: p27.json.id, contract_value: 25800, tax_value: 600, status: "Concluído", items: [{ product: "HyperTalk", days: 2, daily_rate: 12900 }] } });
  check("contratos criados com tax_value", c1.status === 201 && c2.status === 201, c1.status + "/" + c2.status + " " + (c1.text || "").slice(0, 120));
  check("contrato 1 traz tax_value=900", c1.json && c1.json.tax_value === 900, JSON.stringify(c1.json && c1.json.tax_value));
  check("numeração começa em CONT-...-0001/0002", c1.json.code.endsWith("-0001") && c2.json.code.endsWith("-0002"), c1.json.code + " / " + c2.json.code);

  const get1 = await call("GET", "/api/contracts/" + c1.json.id, { token });
  check("GET contrato traz tax_value", get1.json.tax_value === 900);
  const upd = await call("PUT", "/api/contracts/" + c1.json.id, { token, body: { tax_value: 950 } });
  check("PUT contrato atualiza tax_value", upd.json.tax_value === 950, JSON.stringify(upd.json && upd.json.tax_value));
  // Volta para 900 para os testes de soma abaixo.
  await call("PUT", "/api/contracts/" + c1.json.id, { token, body: { tax_value: 900 } });

  // --- settlement preview: soma dos tax_value por contrato (900 + 600 = 1500)
  const prev = await call("POST", "/api/settlements/preview", { token, body: { contract_ids: [c1.json.id, c2.json.id] } });
  check("settlement preview 200", prev.status === 200, prev.status + " " + prev.text.slice(0, 120));
  check("settlement taxes = 1500 (900+600)", prev.json && prev.json.taxes === 1500, "taxes=" + (prev.json && prev.json.taxes));
  check("settlement sem tax_rate no retorno", prev.json && !("tax_rate" in prev.json));
  check("settlement per_contract taxes 900/600",
    prev.json && eq(prev.json.per_contract.map((x) => x.taxes).sort(), [600, 900]));
  check("settlement gross 51600 / net 50100",
    prev.json && prev.json.gross === 51600 && prev.json.net === 50100,
    "gross=" + (prev.json && prev.json.gross) + " net=" + (prev.json && prev.json.net));

  // --- dashboard: taxes_estimate = soma tax_value dos Concluído
  const dash = await call("GET", "/api/dashboard", { token });
  check("dashboard taxes_estimate = 1500", dash.json && dash.json.taxes_estimate === 1500, "taxes_estimate=" + (dash.json && dash.json.taxes_estimate));

  // --- fiscal-documents CRUD
  const fd = await call("POST", "/api/fiscal-documents", { token, body: { contract_id: c1.json.id, type: "fatura", number: "FAT-001", taker_name: "Teste SA", taker_cnpj: "12345678000199", competence_date: "2026-12-20", value: 25800, status: "emitida" } });
  check("cria fiscal-document 201", fd.status === 201, fd.status + " " + fd.text.slice(0, 120));
  const fdId = fd.json && fd.json.id;
  const fdBad = await call("POST", "/api/fiscal-documents", { token, body: { contract_id: c1.json.id, type: "boleto" } });
  check("type inválido → 400", fdBad.status === 400);
  const fdList = await call("GET", "/api/fiscal-documents?contract_id=" + c1.json.id, { token });
  check("lista por contract_id (1)", Array.isArray(fdList.json) && fdList.json.length === 1, JSON.stringify(fdList.json && fdList.json.length));
  const fdSearch = await call("GET", "/api/fiscal-documents?search=FAT-001", { token });
  check("busca por number", Array.isArray(fdSearch.json) && fdSearch.json.length === 1);
  const fdSearch2 = await call("GET", "/api/fiscal-documents?search=Teste%20SA", { token });
  check("busca por taker_name", Array.isArray(fdSearch2.json) && fdSearch2.json.length === 1);
  const fdSearchNone = await call("GET", "/api/fiscal-documents?search=inexistente", { token });
  check("busca sem resultado (0)", Array.isArray(fdSearchNone.json) && fdSearchNone.json.length === 0);
  const fdGet = await call("GET", "/api/fiscal-documents/" + fdId, { token });
  check("GET fiscal-document", fdGet.status === 200 && fdGet.json.number === "FAT-001");
  const fdPut = await call("PUT", "/api/fiscal-documents/" + fdId, { token, body: { status: "cancelada" } });
  check("PUT fiscal-document", fdPut.json.status === "cancelada");
  const fdDel = await call("DELETE", "/api/fiscal-documents/" + fdId, { token });
  check("DELETE fiscal-document", fdDel.status === 200 && fdDel.json.ok === true);
  const fdGone = await call("GET", "/api/fiscal-documents/" + fdId, { token });
  check("GET após DELETE → 404", fdGone.status === 404);
  const fdNoAuth = await call("GET", "/api/fiscal-documents");
  check("fiscal-documents sem token → 401", fdNoAuth.status === 401);

  // --- invoice-data: evento em 2026 → sem NFS-e
  const inv26 = await call("GET", "/api/contracts/" + c1.json.id + "/invoice-data", { token });
  check("invoice-data 2026 → 200", inv26.status === 200, inv26.status + " " + inv26.text.slice(0, 120));
  check("invoice-data 2026 requires_nfse=false", inv26.json && inv26.json.requires_nfse === false);
  check("invoice-data competence = start_date 2026-12-20", inv26.json && inv26.json.competence_date === "2026-12-20");
  check("invoice-data parcelas 50/50 (12900/12900)", inv26.json && eq(inv26.json.parcels.map((x) => x.value), [12900, 12900]));
  check("invoice-data parcela 2 vence start_date - 1 dia (2026-12-19)", inv26.json && inv26.json.parcels[1].due === "2026-12-19", inv26.json && inv26.json.parcels[1].due);
  check("invoice-data banco Asaas 461/0001/6637857-1",
    inv26.json && inv26.json.bank.bank === "461 - Asaas I.P S.A" && inv26.json.bank.account === "6637857-1" && inv26.json.bank.cnpj === "49.904.720/0001-70");
  check("invoice-data nbs 111019000 / código 99.04.01", inv26.json && inv26.json.nbs === "111019000" && inv26.json.fiscal_code_2027 === "99.04.01");
  check("invoice-data tomador = cliente", inv26.json && inv26.json.client && inv26.json.client.cnpj === "12345678000199" && inv26.json.client.name === "Teste SA");
  check("invoice-data legal_note cita Súmula Vinculante 31", inv26.json && /Súmula Vinculante 31/.test(inv26.json.legal_note));
  check("invoice-data service_description traz HyperTalk", inv26.json && /HyperTalk/.test(inv26.json.service_description));

  // --- invoice-data: evento em 2027 → NFS-e obrigatória
  const inv27 = await call("GET", "/api/contracts/" + c2.json.id + "/invoice-data", { token });
  check("invoice-data 2027 requires_nfse=true", inv27.json && inv27.json.requires_nfse === true);
  check("invoice-data 2027 competence 2027-01-10", inv27.json && inv27.json.competence_date === "2027-01-10");
  check("invoice-data 2027 parcela 2 vence 2027-01-09", inv27.json && inv27.json.parcels[1].due === "2027-01-09");
  check("invoice-data 2027 legal_note cita LC 214/2025", inv27.json && /LC 214\/2025/.test(inv27.json.legal_note));
  const inv404 = await call("GET", "/api/contracts/id-inexistente/invoice-data", { token });
  check("invoice-data contrato inexistente → 404", inv404.status === 404);

  // --- admin: seed removido, counts mantido
  const seed = await call("POST", "/admin/seed", { admin: true, body: { table: "clients", rows: [] } });
  check("POST /admin/seed → 404 (removido)", seed.status === 404, "status=" + seed.status);
  const counts = await call("GET", "/admin/counts", { admin: true });
  check("GET /admin/counts 200 (clients=1, contracts=2)", counts.status === 200 && counts.json.clients === 1 && counts.json.contracts === 2, JSON.stringify(counts.json));
  const countsNoToken = await call("GET", "/admin/counts");
  check("GET /admin/counts sem admin token → 401", countsNoToken.status === 401);

  // --- webhook Asaas: eventos de cliente (sync em tempo real da aba Clientes)
  testEnv.ASAAS_API_KEY = "test-key";
  testEnv.WEBHOOK_SECRET = "test-secret";
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts) => {
    const u = String(url);
    if (u === "https://api.asaas.com/v3/customers/cus_del") return new Response("{}", { status: 404 });
    if (u === "https://api.asaas.com/v3/customers/cus_upd") return Response.json({ id: "cus_upd", name: "Cliente Atualizado SA", cpfCnpj: "98765432000188", email: "novo@upd.com", mobilePhone: "(11) 99999-8888" });
    if (u === "https://api.asaas.com/v3/customers/cus_new") return Response.json({ id: "cus_new", name: "Cliente Novo SA", cpfCnpj: "11222333000144", email: "novo@new.com", mobilePhone: null });
    return realFetch(url, opts);
  };
  const wh = (body) => call("POST", "/api/webhooks/asaas", { headers: { "x-webhook-secret": "test-secret" }, body });
  const whNoSecret = await call("POST", "/api/webhooks/asaas", { body: { event: "CUSTOMER_DELETED", customer: { id: "cus_del" } } });
  check("webhook Asaas sem segredo → 401", whNoSecret.status === 401, whNoSecret.status + " " + whNoSecret.text.slice(0, 80));

  const clDel = await call("POST", "/api/clients", { token, body: { razao_social: "Cliente Excluído SA", cnpj: "55555555000166", asaas_customer_id: "cus_del" } });
  check("cria cliente cus_del 201", clDel.status === 201, clDel.status + " " + clDel.text.slice(0, 120));
  const delEv = await wh({ event: "CUSTOMER_DELETED", customer: { id: "cus_del" } });
  check("CUSTOMER_DELETED 200 + deleted", delEv.status === 200 && delEv.json && delEv.json.deleted === true, delEv.status + " " + delEv.text.slice(0, 120));
  const listAfterDel = await call("GET", "/api/clients?search=Exclu%C3%ADdo", { token });
  check("cliente excluído some da lista", Array.isArray(listAfterDel.json) && listAfterDel.json.length === 0, JSON.stringify(listAfterDel.json));
  const getDel = await call("GET", "/api/clients/" + clDel.json.id, { token });
  check("GET do excluído ainda retorna (deleted_at)", getDel.status === 200 && !!getDel.json.deleted_at, getDel.status + " " + getDel.text.slice(0, 120));
  const restEv = await wh({ event: "CUSTOMER_RESTORED", customer: { id: "cus_del" } });
  check("CUSTOMER_RESTORED 200 + restored", restEv.status === 200 && restEv.json && restEv.json.restored === true, restEv.status + " " + restEv.text.slice(0, 120));
  const listAfterRest = await call("GET", "/api/clients?search=Exclu%C3%ADdo", { token });
  check("cliente restaurado volta à lista", Array.isArray(listAfterRest.json) && listAfterRest.json.length === 1, JSON.stringify(listAfterRest.json));

  const clUpd = await call("POST", "/api/clients", { token, body: { razao_social: "Cliente Antigo SA", cnpj: "98765432000188", asaas_customer_id: "cus_upd" } });
  check("cria cliente cus_upd 201", clUpd.status === 201, clUpd.status + " " + clUpd.text.slice(0, 120));
  const updEv = await wh({ event: "CUSTOMER_UPDATED", customer: { id: "cus_upd" } });
  check("CUSTOMER_UPDATED 200 + updated", updEv.status === 200 && updEv.json && updEv.json.updated === true, updEv.status + " " + updEv.text.slice(0, 120));
  const getUpd = await call("GET", "/api/clients/" + clUpd.json.id, { token });
  check("UPDATE reflete nome/e-mail do Asaas", getUpd.json.razao_social === "Cliente Atualizado SA" && getUpd.json.email === "novo@upd.com", getUpd.text.slice(0, 120));
  const newEv = await wh({ event: "CUSTOMER_CREATED", customer: { id: "cus_new" } });
  check("CUSTOMER_CREATED 200 + created", newEv.status === 200 && newEv.json && newEv.json.created === true, newEv.status + " " + newEv.text.slice(0, 120));
  const listNew = await call("GET", "/api/clients?search=Cliente%20Novo", { token });
  check("cliente criado aparece na lista", Array.isArray(listNew.json) && listNew.json.length === 1, JSON.stringify(listNew.json));
  const ghostEv = await wh({ event: "CUSTOMER_DELETED", customer: { id: "cus_fantasma" } });
  check("CUSTOMER_DELETED de id desconhecido não quebra", ghostEv.status === 200 && ghostEv.json && ghostEv.json.ok === false, ghostEv.status + " " + ghostEv.text.slice(0, 120));
  globalThis.fetch = realFetch;

  // --- reconciliação de clientes (exclusão no Asaas some da aba)
  testEnv.ASAAS_API_KEY = "test-key";
  globalThis.fetch = async (url, opts) => {
    const u = String(url);
    if (u.startsWith("https://api.asaas.com/v3/customers")) {
      const live = [
        { id: "cus_upd", name: "Cliente Atualizado SA", cpfCnpj: "98765432000188", email: "novo@upd.com", mobilePhone: "(11) 99999-8888" },
        { id: "cus_new", name: "Cliente Novo SA", cpfCnpj: "11222333000144", email: "novo@new.com", mobilePhone: null },
      ];
      return Response.json({ data: live, hasMore: false, totalCount: live.length });
    }
    if (u.startsWith("https://api.asaas.com/v3/payments")) return Response.json({ data: [], hasMore: false, totalCount: 0 });
    return realFetch(url, opts);
  };
  const syncAdmin = await call("POST", "/admin/sync-asaas-customers", { admin: true, body: {} });
  check("sync admin 200 + exclui 1 (cus_del fora da lista)", syncAdmin.status === 200 && syncAdmin.json && syncAdmin.json.clientes_excluidos === 1, syncAdmin.status + " " + syncAdmin.text.slice(0, 160));
  const listSyncDel = await call("GET", "/api/clients?search=Exclu%C3%ADdo", { token });
  check("reconciliação tira o excluído da lista", Array.isArray(listSyncDel.json) && listSyncDel.json.length === 0, JSON.stringify(listSyncDel.json));
  const syncNoAdmin = await call("POST", "/admin/sync-asaas-customers", { body: {} });
  check("sync admin sem token → 401", syncNoAdmin.status === 401, syncNoAdmin.status + "");
  globalThis.fetch = async (url, opts) => {
    const u = String(url);
    if (u.startsWith("https://api.asaas.com/v3/customers")) {
      const live = [
        { id: "cus_del", name: "Cliente Excluído SA", cpfCnpj: "55555555000166", email: null, mobilePhone: null },
        { id: "cus_upd", name: "Cliente Atualizado SA", cpfCnpj: "98765432000188", email: "novo@upd.com", mobilePhone: "(11) 99999-8888" },
        { id: "cus_new", name: "Cliente Novo SA", cpfCnpj: "11222333000144", email: "novo@new.com", mobilePhone: null },
      ];
      return Response.json({ data: live, hasMore: false, totalCount: live.length });
    }
    if (u.startsWith("https://api.asaas.com/v3/payments")) return Response.json({ data: [], hasMore: false, totalCount: 0 });
    return realFetch(url, opts);
  };
  const syncBack = await call("POST", "/admin/sync-asaas-customers", { admin: true, body: {} });
  check("sync com cus_del de volta exclui 0", syncBack.status === 200 && syncBack.json && syncBack.json.clientes_excluidos === 0, syncBack.status + " " + syncBack.text.slice(0, 160));
  const listSyncBack = await call("GET", "/api/clients?search=Exclu%C3%ADdo", { token });
  check("reconciliação restaura o cliente na lista", Array.isArray(listSyncBack.json) && listSyncBack.json.length === 1, JSON.stringify(listSyncBack.json));
  const syncFull = await call("POST", "/api/sync/asaas", { token, body: {} });
  check("sync manual (completo) 200", syncFull.status === 200 && syncFull.json && typeof syncFull.json.pagamentos_importados === "number", syncFull.status + " " + syncFull.text.slice(0, 160));
  globalThis.fetch = realFetch;

  console.log(results.join("\n"));
  console.log(`\n${pass} PASS, ${fail} FAIL`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error("ERRO no smoke test:", e); process.exit(1); });
