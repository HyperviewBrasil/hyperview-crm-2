# HyperCRM 2.0 — API Worker (deploy)

Código-fonte da API em `worker_src.js` (o que se edita); `worker.js` é gerado
por `build.py` (worker_src.js + `lib/pdf.js` + `lib/autentique.js`).
Deploy via `deploy_worker.py` (coordenador). NÃO mexe no CRM atual nem no
Supabase.

## Build

```bash
python3 deploy/build.py   # gera worker.js (< 120 KiB) e roda node --check
node deploy/smoke_test.js  # smoke test com D1/KV stubados (node:sqlite)
```

## Princípios (decisão do usuário, 07/12/2026)

- **Não há migração.** O sistema começa do zero; a base de clientes vem da
  sincronização com o Asaas (`POST /api/sync/asaas`). **Não existe endpoint
  de seed** — `POST /admin/seed` foi removido e retorna 404.
- **Imposto do Simples é por contrato, não alíquota global.** Cada contrato
  tem o campo editável `tax_value` (REAL, coluna `contracts.tax_value`).
  O `tax_value` **não** entra no `contract_value` (custo interno da empresa,
  não cobrado do cliente) e **não** aparece no PDF do contrato (documento
  voltado ao cliente). A settings `tax_rate_suggestion` (default `6`) é só
  uma sugestão que o frontend usa para pré-preencher o campo — o Worker
  **nunca** a aplica automaticamente em cálculo nenhum.
- **Numeração max+1**: `PROP-<ano>-XXXX` / `CONT-<ano>-XXXX` (maior existente
  + 1). Com a base vazia, começa naturalmente em `0001`.

## Autenticação

Bearer stateless (`token = base64url(user) + "." + sha256hex(user + ":" +
passwordHash)`, hash em settings `user_<nome>_password`). Usuários: `daniel`,
`natan`. `/api/auth/login` e `/api/health` são públicas; `/admin/*` e
`POST /upload` usam `x-admin-token` / `x-upload-token` == `ADMIN_TOKEN`;
demais `/api/*` exigem Bearer.

## Endpoints

| Método | Rota | Auth | Descrição |
|---|---|---|---|
| GET | `/api/health` | — | `{ok:true}` |
| POST | `/api/auth/login` | — | `{user, password}` → `{token, user}` |
| GET | `/api/dashboard` | Bearer | Totais, próximos eventos, mensal; `taxes_estimate` = soma dos `tax_value` dos contratos `Concluído` |
| GET/POST | `/api/clients` | Bearer | Lista (filtro `search=`) / cria |
| GET/PUT/DELETE | `/api/clients/:id` | Bearer | DELETE bloqueia se houver propostas |
| GET/POST | `/api/proposals` | Bearer | Lista (`status=`, `search=`) / cria (código `PROP-AAAA-NNNN`) |
| GET/PUT/DELETE | `/api/proposals/:id` | Bearer | DELETE = arquiva (`status='Arquivado'`) |
| GET/POST | `/api/contracts` | Bearer | Lista (`status=`) / cria (código `CONT-AAAA-NNNN`); `tax_value` aceito no create e no update |
| GET/PUT/DELETE | `/api/contracts/:id` | Bearer | GET inclui `tax_value` e `client`/`proposal`; DELETE = arquiva |
| GET | `/api/contracts/:id/pdf` | Bearer | PDF do contrato (sem `tax_value`) |
| GET | `/api/contracts/:id/preview` | Bearer | Prévia HTML do contrato |
| POST | `/api/contracts/:id/send-signature` | Bearer | Envia p/ Autentique (`confirm=true`; 503 sem `AUTENTIQUE_API_KEY`) |
| GET | `/api/contracts/:id/signature-status` | Bearer | Status da assinatura (503 sem `AUTENTIQUE_API_KEY`) |
| GET | `/api/contracts/:id/invoice-data` | Bearer | Dados p/ fatura e NFS-e (ver abaixo) |
| GET/POST | `/api/fiscal-documents` | Bearer | Lista (`contract_id=`, `type=`, `status=`, `search=` por tomador, número ou chave de acesso) / cria |
| GET/PUT/DELETE | `/api/fiscal-documents/:id` | Bearer | CRUD de fatura/NFS-e |
| GET/POST | `/api/invoices` | Bearer | Lista (`contract_id=`) / cria |
| PUT | `/api/invoices/:id` | Bearer | Atualiza |
| GET | `/api/payments` | Bearer | Lista (`status=`, `client_id=`) |
| GET/POST | `/api/expenses` | Bearer | Lista (`contract_id=`) / cria |
| DELETE | `/api/expenses/:id` | Bearer | Exclui |
| POST | `/api/sync/asaas` | Bearer | Sincroniza clientes e pagamentos do Asaas (503 sem `ASAAS_API_KEY`) |
| POST | `/api/settlements/preview` | Bearer | Prévia do acerto sem salvar; `taxes` = soma dos `tax_value` dos contratos selecionados |
| POST | `/api/settlements` | Bearer | Cria fechamento (`period_label`, `contract_ids`, `reimbursements?`) |
| POST | `/api/settlements/:id/close` | Bearer | Fecha o acerto |
| GET | `/api/settlements`, `/api/settlements/:id` | Bearer | Lista / detalhe (com reembolsos) |
| GET | `/api/settings` | Bearer | Todas as settings (hashes de senha nunca voltam) |
| PUT | `/api/settings` | Bearer | Grava setting; senha em texto claro vira sha256 hex |
| GET | `/admin/counts` | x-admin-token | Contagem de registros por tabela |
| POST | `/upload` | x-upload-token | Sobe arquivo p/ KV (`key` começando com `app/`, `content_base64`) |

## Acerto entre sócios (settlements)

`taxes` = soma do `tax_value` de **cada contrato selecionado** (`0` quando
`null`). Não há mais alíquota global nem `tax_rate` no retorno do preview.
`net = gross − taxes − costs − reimbursements`, dividido meio a meio
(`daniel_share` / `natan_share`).

## GET /api/contracts/:id/invoice-data

Retorna tudo para gerar a fatura e preparar a NFS-e:

```json
{
  "contract": { "...contrato, com tax_value e items..." },
  "client": { "name", "razao_social", "cnpj", "address", "email" },
  "value": 25800,
  "parcels": [
    { "n": 1, "value": 12900, "due": "2026-12-07" },
    { "n": 2, "value": 12900, "due": "2026-12-19" }
  ],
  "bank": { "bank": "461 - Asaas I.P S.A", "agency": "0001",
            "account": "6637857-1", "holder": "HYPERVIEW MARKETING E EVENTOS",
            "cnpj": "49.904.720/0001-70" },
  "competence_date": "2026-12-20",
  "nbs": "111019000",
  "fiscal_code_2027": "99.04.01",
  "requires_nfse": false,
  "service_description": "2x HyperTalk",
  "legal_note": "..."
}
```

- `parcels`: 50/50 do `contract_value`. Parcela 1 vence na data da assinatura
  (ou da criação, se ainda não assinado); parcela 2 vence em
  `start_date − 1 dia` (dia anterior à montagem do evento).
- `competence_date` = `start_date` do evento (da proposta do contrato).
- **Regra fiscal**: `competence_date < 2027-01-01` → `requires_nfse=false`
  (locação de bens móveis sem ISS — STF, Súmula Vinculante 31; fatura +
  contrato são o documento, sem NFS-e). `competence_date >= 2027-01-01` →
  `requires_nfse=true` (LC 214/2025, art. 60, código `99.04.01` — a partir de
  01/01/2027 a locação de bens móveis exige documento fiscal eletrônico).

## Documentos fiscais (fiscal_documents)

Tabela: `id, contract_id, type [fatura|nfse], number, access_key, portal_url,
competence_date, value, taker_name, taker_cnpj, status, issued_at`.
`POST` exige `contract_id` existente e `type` (quando informado) `fatura`
ou `nfse`. `GET` com `search=` busca em `taker_name`, `number` ou
`access_key`. `DELETE` exclui o registro (não há arquivamento).

## Testado (smoke test local, `node deploy/smoke_test.js`)

44 casos, todos PASS (07/12/2026): login 200/token, 401 sem token, CRUD de
cliente/proposta/contrato com `tax_value`, numeração `CONT-…-0001/0002`,
settlement preview com `tax_value` 900 + 600 → `taxes` 1500 (sem `tax_rate`
no retorno), dashboard `taxes_estimate` 1500, CRUD completo de
fiscal-documents (incl. busca por número/tomador e `type` inválido → 400),
invoice-data com evento em 2026 (`requires_nfse=false`, parcela 2 em
`start_date − 1 dia`, banco Asaas, NBS `111019000`) e em 2027
(`requires_nfse=true`, `legal_note` LC 214/2025), `POST /admin/seed` → 404,
`GET /admin/counts` 200 com admin token e 401 sem ele.

## Pendente (não é deste Worker)

- Secrets `ASAAS_API_KEY` e `AUTENTIQUE_API_KEY` ainda a configurar no
  Worker (endpoints correspondentes retornam 503 claro sem eles).
- Senhas `user_daniel_password` / `user_natan_password` a definir via
  `PUT /api/settings` (coordenador).
- `tax_rate_suggestion` (default `6`) é só sugestão p/ o frontend; o Worker
  não a lê.
- Deploy não executado (por decisão da tarefa).

## Nota do coordenador — deploy 08/12/2026
- Worker convertido para **ES module** (`export default { fetch }`): o binding D1 é rejeitado em Worker service-worker (erro 100329). O deploy usa PUT multipart (metadata com `main_module` + bindings + `compatibility_date`) — não há PATCH de settings.
- `run_cf` com timeout de **600s** (a aprovação do usuário estourou os 180s uma vez; o PUT é idempotente, pode repetir).
- `deploy_worker.py` aceita ID de D1 em formato UUID (não só hex de 32 chars).
- `GET /api/settlements` usa `ORDER BY rowid` (a tabela não tem `created_at`).
- Frontend usa o campo `tax_value` (coluna `contracts.tax_value`); `tax_rate` global não existe mais — só `tax_rate_suggestion` como sugestão.
- Deploy executado com sucesso em 08/12/2026 ~03:17 UTC: https://hyperview-crm.hyperviewbrasil.workers.dev/ (subdomain habilitado). Frontend subido via `upload_app.py` para o KV (`app/index.html`).
- Pendente: secrets `ASAAS_API_KEY` e `AUTENTIQUE_API_KEY` no Worker (503 até configurar) e troca das senhas iniciais (`hyperview123`).
