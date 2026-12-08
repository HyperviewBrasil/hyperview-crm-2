# HyperCRM 2.0 — Worker + API (Cloudflare Workers + D1 + KV)

Novo CRM da Hyperview. NÃO mexe no CRM atual nem no Supabase.

## Estrutura

- `deploy/worker_src.js` — lógica da API (o que se edita; ~43 KiB).
- `deploy/worker.js` — gerado por `build.py` (worker_src.js + lib/).
- `deploy/build.py` — monta `worker.js`, verifica tamanho < 120 KiB e `node --check`.
- `deploy/deploy_worker.py` — deploy: PUT script + PATCH settings (bindings D1 `DB`
  + KV `CRM_KV`, var `ADMIN_TOKEN`) + POST subdomain. Lê `deploy/infra.json`
  (D1 `hyperview-crm` + KV `hyperview-crm-assets`) e `deploy/admin_token.txt`
  (gera token hex, modo 600, se não existir).
- `deploy/upload_app.py` — sobe `app/index.html` (ou outro arquivo sob `app/`)
  para o KV via POST `/upload` do Worker.
- `lib/pdf.js`, `lib/autentique.js` — módulos de PDF e Autentique (outro agente).
- `deploy/schema.sql` — schema D1 (agente de infra).

## Ordem de deploy (coordenador)

1. Infra pronta (`deploy/infra.json` com os IDs do D1 e do KV).
2. `python3 deploy/build.py` — gera `deploy/worker.js` (hoje 90,2 KiB, `node --check` OK).
3. `python3 deploy/deploy_worker.py` — publica o Worker em
   `https://hyperview-crm.hyperviewbrasil.workers.dev/`.
4. Configurar os secrets `AUTENTIQUE_API_KEY` e `ASAAS_API_KEY` no Worker.
5. Criar as senhas: `PUT /api/settings` com
   `{"key":"user_daniel_password","value":"<senha em texto claro ou sha256 hex>"}` e
   o mesmo para `user_natan_password` (texto claro é convertido para sha256 na gravação).
   Imposto do Simples é por contrato (`tax_value`, campo editável) — não há
   alíquota global; `tax_rate_suggestion` (default `"6"`) é só a sugestão que
   o frontend usa para pré-preencher o campo.
6. `python3 deploy/upload_app.py` — sobe o frontend (`app/index.html`).

## Autenticação

Bearer stateless: `token = base64url(user) + "." + sha256hex(user + ":" + passwordHash)`,
`passwordHash` em settings `user_<nome>_password`. Usuários: `daniel`, `natan`.
`/api/auth/login` e `/api/health` são públicas; `/admin/*` e `POST /upload` usam
`x-admin-token` / `x-upload-token` == `ADMIN_TOKEN`; demais `/api/*` exigem Bearer.

## Endpoints

Ver a lista completa no cabeçalho de `deploy/worker_src.js`. Inclui: health, login,
dashboard, CRUD de clients/proposals/contracts (códigos `PROP-AAAA-NNNN` /
`CONT-AAAA-NNNN` = maior + 1), PDF e preview do contrato, envio para assinatura
Autentique (`confirm=true` obrigatório; 503 claro sem `AUTENTIQUE_API_KEY`),
status da assinatura, invoices, payments, expenses, sync Asaas (503 sem
`ASAAS_API_KEY`), settlements (preview sem salvar / criar / fechar / listar;
imposto = soma do `tax_value` de cada contrato), fiscal-documents (CRUD de
faturas/NFS-e), invoice-data do contrato, settings e admin counts.
Não há endpoint de seed (removido — o sistema começa do zero via sync Asaas).

## Testado

- `build.py`: monta `worker.js` (90,2 KiB) com os módulos lib/ reais; `node --check` OK.
- Smoke test com D1/KV stubados em Node (`node deploy/smoke_test.js`, 44 casos,
  07/12): health, login 401/200 (token confere com a fórmula da especificação),
  dashboard com token, 401 sem token, 404 de rota, 503 de Autentique ausente,
  frontend servido do KV, admin token errado, settlement preview com
  `tax_value` por contrato (900+600 → taxes 1500), CRUD de fiscal-documents,
  invoice-data 2026 (`requires_nfse=false`) e 2027 (`requires_nfse=true`),
  `POST /admin/seed` → 404.
- Parser de `infra.json` do `deploy_worker.py` validado com dois formatos.

## NÃO testado (depende de deploy real)

- Nenhuma chamada contra Cloudflare/D1/KV reais: `deploy/infra.json` ainda não existe
  e o deploy NÃO foi executado (por decisão da tarefa).
- PDF real e Autentique real: `lib/pdf.js` e `lib/autentique.js` já existem e foram
  incluídos no build, mas `generateContractPDF` / `autentiqueCreateDocument` nunca
  rodaram de verdade; o smoke test só verificou 404 antes de gerar o PDF.
- Sync Asaas real e upload do frontend: só existem os scripts.
