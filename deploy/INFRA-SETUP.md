# HyperCRM 2.0 — Guia de infraestrutura (D1 + KV + Workers)

> Como recriar **toda** a infraestrutura do CRM do zero — ou como entender a
> que já existe. Este documento é a referência de infra do repositório; o
> manual de operação do código é o `AGENTS.md` (leia os dois).
>
> Estado atual (08/12/2026): tudo abaixo já existe e está ao vivo. Use este
> guia para **recriar** a infra (conta nova, desastre, ambiente de teste) ou
> para auditar o que está no ar. Nada aqui contém segredo: chaves e senhas
> nunca vão para o Git (ver `AGENTS.md` §14).

## 0. Inventário — o que existe hoje

| Recurso | Nome | Identificador |
|---|---|---|
| Conta Cloudflare | `hyperview` (hyperviewbrasil@gmail.com) | `5b78000e3fe10955fc11f191528ad19f` |
| Worker (CRM) | `hyperview-crm` | — |
| D1 (banco do CRM) | `hyperview-crm` | `bae49c55-b45d-4545-a431-44bfbb4b7819` |
| KV (frontend + ativos) | `hyperview-crm-assets` | `d35e613566d441119c2fd7ed6d0daa83` |
| Worker receptor Asaas | `asaas-webhook` | — |
| KV do receptor Asaas | `asaas-webhook-events` | `66c7c28ddfef4538a88df1fa048724c9` |
| Worker receptor Autentique | `autentique-webhook` | — |
| KV do receptor Autentique | `autentique-webhook-events` | `586c474c7d3647c1aa8cd4a9abeab26b` |
| URL ao vivo | https://hyperview-crm.hyperviewbrasil.workers.dev/ | — |
| Domínio próprio | https://crm.expert360.com.br/ | zona `expert360.com.br` |
| Webhook Asaas (produção) | `Dani - Asaas Webhook` | `b841d83b-27c0-49eb-ab44-4bde13c5a944` |

Arquitetura (resumo):

```
Navegador ──► Worker hyperview-crm (workers.dev / crm.expert360.com.br)
                 ├─ GET /            → serve app/index.html (do KV)
                 ├─ /api/*           → JSON API, auth Bearer (login)
                 ├─ /admin/*         → automação (x-admin-token)
                 ├─ POST /upload    → recebe o frontend (chunks base64 → KV)
                 ├─ D1 (binding DB) → todos os dados do CRM
                 ├─ KV (binding CRM_KV) → frontend + ativos
                 └─ Service Binding env.CRM ← receptores de webhook
Receptores (Workers separados, pasta webhooks/)
  asaas-webhook ──► POST /api/webhooks/asaas
  autentique-webhook ──► POST /api/webhooks/autentique
APIs externas: Asaas (clientes/cobranças), Autentique (assinatura),
BrasilAPI (consulta de CNPJ).
```

Os IDs de D1 e KV do CRM vivem em `deploy/infra.json` (sem segredos):

```json
{"account_id":"5b78000e3fe10955fc11f191528ad19f",
 "d1_database_id":"bae49c55-b45d-4545-a431-44bfbb4b7819",
 "d1_database_name":"hyperview-crm",
 "kv_namespace_id":"d35e613566d441119c2fd7ed6d0daa83",
 "kv_namespace_name":"hyperview-crm-assets"}
```

## 1. Pré-requisitos

- Conta Cloudflare com acesso a Workers, D1 e KV (plano Free basta para o
  CRM; o envio de e-mail — `POST /api/proposals/:id/send-email` — exige
  Workers Paid, ver §6).
- `wrangler` instalado (`npm i -g wrangler`) e logado (`npx wrangler login`),
  **ou** acesso ao painel da Cloudflare (o guia mostra os dois caminhos).
- Python 3.11+ e Node.js 20+ (para `deploy/build.py`, `deploy/smoke_test.js`
  e os scripts de deploy/upload). `esbuild` instalado (`npm i -g esbuild`)
  para a minificação total do build (sem ele, o build segue sem minificar
  e pode estourar o teto — ver §5).
- Chaves das APIs externas (guardadas fora do Git): Asaas produção e
  Autentique. Sem elas o CRM sobe, mas sync/assinatura devolvem 503 claro.

## 2. Banco D1 — criar do zero

### 2.1 Criar o banco

Via `wrangler` (recomendado):

```bash
npx wrangler d1 create hyperview-crm
# anote o database_id devolvido e coloque em deploy/infra.json
# (campo d1_database_id) junto com o account_id.
```

Via painel: Cloudflare → **Workers & Pages → D1 SQL Database → Create**,
nome `hyperview-crm` → copie o **Database ID** para o `infra.json`.

> O nome do banco é `hyperview-crm`. O ID é o que o Worker usa no binding
> `DB`; trocar o banco depois exige republicar o Worker (o
> `deploy_worker.py` lê o `infra.json`).

### 2.2 Aplicar o schema

O schema completo está em `deploy/schema.sql`. São **10 tabelas**:

| Tabela | Conteúdo |
|---|---|
| `clients` | Clientes (CNPJ único, `asaas_customer_id`, `deleted_at` p/ soft-delete) |
| `proposals` | Propostas (`code` único `PROP-AAAA-NNNN`, `public_token` do link público) |
| `contracts` | Contratos (`code` único `CONT-AAAA-NNNN`, `signature_state`, `signed_at`) |
| `invoices` | Faturas por contrato (parcelas, receita/despesa/lucro) |
| `payments` | Espelho das cobranças do Asaas (`asaas_payment_id` único) |
| `expenses` | Despesas por evento/contrato |
| `settlements` | Acertos entre sócios (Daniel/Natan, meio a meio) |
| `reimbursements` | Reembolsos ligados a um acerto |
| `settings` | Chave/valor (senhas, `tax_rate_suggestion`, `users`) |
| `fiscal_documents` | Faturas e NFS-e emitidas |

Aplicar (remoto = produção):

```bash
npx wrangler d1 execute hyperview-crm --remote --file=deploy/schema.sql
```

Via painel: D1 → banco `hyperview-crm` → **Console** → cole o conteúdo de
`deploy/schema.sql` → **Execute**.

O schema já inclui os índices (`idx_proposals_client_id`,
`idx_proposals_status`, `idx_proposals_public_token` UNIQUE,
`idx_contracts_*`, `idx_payments_*`, `idx_fiscal_contract`) e o seed de
settings:

```sql
INSERT OR IGNORE INTO settings (key, value) VALUES ('tax_rate_suggestion', '6');
INSERT OR IGNORE INTO settings (key, value) VALUES ('users', '["Daniel", "Natan"]');
```

Conferir:

```bash
npx wrangler d1 execute hyperview-crm --remote \
  --command="SELECT name FROM sqlite_master WHERE type='table' ORDER BY name"
# esperado: clients, contracts, expenses, fiscal_documents, invoices,
# payments, proposals, reimbursements, settings, settlements
```

### 2.3 Migrações aplicadas depois do schema

Duas colunas foram adicionadas após a criação inicial. **Em um banco novo
criado a partir do `schema.sql` atual, elas já existem** (o schema foi
atualizado). Em um banco antigo, aplique:

```bash
# 1) soft-delete de clientes (sincronização com o Asaas)
npx wrangler d1 execute hyperview-crm --remote \
  --command="ALTER TABLE clients ADD COLUMN deleted_at TEXT"
# erro "duplicate column name" = a coluna já existe; pode ignorar.

# 2) token do link público da proposta
npx wrangler d1 execute hyperview-crm --remote \
  --command="ALTER TABLE proposals ADD COLUMN public_token TEXT"
npx wrangler d1 execute hyperview-crm --remote \
  --command="CREATE UNIQUE INDEX IF NOT EXISTS idx_proposals_public_token ON proposals(public_token)"
```

> **Migração preguiçosa no Worker:** o Worker também cria essas colunas
> sozinho na primeira necessidade (ALTER tolerante a "duplicate column",
> uma vez por isolado — ver `ensurePublicTokenCol()` em
> `deploy/worker_src.js`). Por isso, em produção, nenhuma migração manual
> é obrigatória; os comandos acima são para quem prefere aplicar
> explicitamente. O script `deploy/d1_migrate_deleted_at.py` mostra o
> padrão de migração via API da Cloudflare.

### 2.4 Regras do banco que o código assume

- **Tipos:** `TEXT` para ids e datas (ISO 8601), `REAL` para valores,
  JSON guardado como `TEXT` (`items`, `installments`, `signature_state`).
- **Numeração max+1 (nunca COUNT):** `PROP-AAAA-NNNN` e `CONT-AAAA-NNNN`
  usam o maior código existente + 1. Com a base vazia, começa em `0001`.
- **Soft-delete de clientes:** cliente excluído no Asaas some da lista
  (`WHERE deleted_at IS NULL`), mas propostas/contratos/pagamentos dele
  continuam intactos. `getClient` por id NÃO filtra `deleted_at`.
- **Sem seed de dados:** por decisão do dono, o CRM começa **vazio**. Não
  existe endpoint de seed (`POST /admin/seed` retorna 404). A base de
  clientes vem da sincronização com o Asaas (`POST /api/sync/asaas` ou o
  cron de reconciliação — ver §7). Os scripts de seed antigos foram
  cancelados e **não** estão no Git (`deploy/_cancelled/`, `data/`).
- **Backups:** o D1 não tem backup automático no plano Free. Para
  exportar: `npx wrangler d1 export hyperview-crm --remote --output=backup.sql`
  (ou `--output=backup.sqlite` conforme a versão do wrangler).

## 3. KV — criar do zero

### 3.1 Criar o namespace

Via `wrangler`:

```bash
npx wrangler kv namespace create hyperview-crm-assets
# anote o namespace_id e coloque em deploy/infra.json
# (campo kv_namespace_id).
```

Via painel: Cloudflare → **Storage → KV → Create namespace**, nome
`hyperview-crm-assets` → copie o **Namespace ID** para o `infra.json`.

> O KV se chama `hyperview-crm-assets`. O binding no Worker é **`CRM_KV`**.
> O Worker lê o frontend e os ativos **deste** namespace.

### 3.2 O que vive no KV (chaves)

| Chave | Conteúdo | Tamanho atual |
|---|---|---|
| `app/index.html` | Frontend completo do CRM (SPA) | ~199.638 bytes |
| `app/desenho-tecnico-hypertalk.jpg` | Imagem oficial do desenho técnico do HyperTalk (anexo do PDF e da página pública) | 413.939 bytes |

Regras do endpoint de upload do Worker (`POST /upload`, header
`x-upload-token` == `ADMIN_TOKEN`):

- Só aceita chaves começando com `app/`.
- O conteúdo vai em **base64** (`content_base64`); arquivos grandes são
  enviados em pedaços (o Worker guarda os pedaços e remonta — ver
  `deploy/upload_app.py` e `deploy/upload_tech_image.py`).
- **O KV guarda o TEXTO base64, não os bytes do arquivo.** Ao servir
  qualquer coisa do KV como binário (ex.: a imagem do desenho), o Worker
  decodifica com `b64ToBytes` — `KV.get(key, "arrayBuffer")` devolveria os
  bytes do texto base64 e o navegador não decodificaria a imagem.

### 3.3 Subir o frontend e a imagem

Depois do Worker publicado (ver §5), com o `ADMIN_TOKEN` em
`deploy/admin_token.txt` (o `deploy_worker.py` gera um token hex, modo
600, se não existir):

```bash
python3 deploy/upload_app.py          # sobe app/index.html para o KV
python3 deploy/upload_tech_image.py   # sobe o desenho técnico (app/desenho-tecnico-hypertalk.jpg)
```

Conferir no painel: Storage → KV → namespace `hyperview-crm-assets` →
as chaves `app/index.html` e `app/desenho-tecnico-hypertalk.jpg` devem
estar listadas.

> **Atenção ao cache:** o Worker serve o frontend com
> `Cache-Control: public, max-age=300`. Depois de um upload, o navegador
> pode mostrar a versão antiga por até 5 minutos — use hard refresh
> (Ctrl+Shift+R) ou abra com `?v=<novo>` na URL para conferir.

## 4. Worker `hyperview-crm` — bindings e variáveis

### 4.1 Criar/publicar o Worker

O caminho oficial do repositório é o script (ele **preserva os bindings**
existentes — nunca faça PUT de metadata parcial):

```bash
python3 deploy/build.py          # gera deploy/worker.js (< 120 KiB) e roda node --check
node deploy/smoke_test.js         # 143 testes — todos precisam passar antes do deploy
python3 deploy/deploy_worker.py  # PUT script + PATCH settings + POST subdomain
```

O `deploy_worker.py` lê `deploy/infra.json` (account, D1, KV) e
`deploy/admin_token.txt`, e publica em
`https://hyperview-crm.hyperviewbrasil.workers.dev/`.

Alternativa com wrangler (requer `wrangler.toml` — **não existe neste
repositório**; o deploy é feito pelo script Python): `npx wrangler deploy`
com um `wrangler.toml` equivalente. Prefira o script do repo.

### 4.2 Bindings do Worker

| Binding | Tipo | Valor / origem |
|---|---|---|
| `DB` | D1 | banco `hyperview-crm` (§2) |
| `CRM_KV` | KV | namespace `hyperview-crm-assets` (§3) |
| `ADMIN_TOKEN` | variável (texto) | token hex gerado por `deploy_worker.py`, guardado em `deploy/admin_token.txt` (modo 600, **fora do Git**) |
| `ASAAS_API_KEY` | variável (texto) | chave de API do Asaas **produção** — sem ela, sync e pagamentos devolvem 503 |
| `AUTENTIQUE_API_KEY` | variável (texto) | chave Bearer da Autentique — sem ela, assinatura devolve 503 |
| `WEBHOOK_SECRET` | variável (texto) | segredo compartilhado com os receptores de webhook (§7); gerado por `webhooks/deploy/deploy_webhooks.py` |
| `CRM` (nos receptores) | service binding | aponta para o Worker `hyperview-crm` (ver §7) |
| `SEB` | send_email | **opcional / pendente** — só para o envio de e-mail (§6) |

> As chaves hoje estão como variáveis `plain_text` no Worker. O ideal é
> convertê-las em **secrets** de verdade (`npx wrangler secret put
> ASAAS_API_KEY` etc. — ver `AGENTS.md` §14, pendência aberta).

### 4.3 Teto de tamanho (armadilha conhecida)

- O Worker precisa caber em **120 KiB** (gate do `build.py`).
- O CLI da Cloudflare aceita **no máximo 128 KiB por argumento**
  (`--arguments-json`, um elemento argv; acima disso dá `E2BIG`).
- Estado atual (08/12/2026): **120.969 bytes (118,1 KiB)** — folga de só
  ~1,9 KiB. O `build.py` economiza descartando comentários/indentação e
  rodando `esbuild --minify` (identificadores intactos). **Futuras
  adições exigirão cortes.** O código vai dentro de um template literal
  (crases) no snippet passado ao CLI — o limite real a vigiar é o argv
  (`len(json.dumps(...))`), não só o tamanho do `worker.js`.
- `deploy/worker.js` é **gerado** — nunca edite à mão e nunca commite
  (está no `.gitignore`).

### 4.4 Domínio próprio

O CRM responde também em **https://crm.expert360.com.br/** (verificado
08/12/2026). Para recriar: painel Cloudflare → Worker `hyperview-crm` →
**Settings → Domains → Add Custom Domain** → `crm.expert360.com.br`
(a zona `expert360.com.br` precisa estar na conta; o DNS é gerenciado
automaticamente pelo Workers Custom Domain).

## 5. Primeiro uso (depois do deploy)

```bash
# 1) Saúde
curl https://hyperview-crm.hyperviewbrasil.workers.dev/api/health
# {"ok":true}

# 2) Criar as senhas (texto claro é convertido para sha256 hex na gravação)
curl -X PUT https://hyperview-crm.hyperviewbrasil.workers.dev/api/settings \
  -H "Authorization: Bearer <token-admin-ou-login>" \
  -H "Content-Type: application/json" \
  -d '{"key":"user_daniel_password","value":"<senha>"}'
# repetir para user_natan_password
```

> As senhas iniciais ficam **só** no `RELATORIO.md` local (fora do Git).
> Troque-as no primeiro acesso.

```bash
# 3) Login
curl -X POST https://hyperview-crm.hyperviewbrasil.workers.dev/api/auth/login \
  -H "Content-Type: application/json" \
  -d '{"user":"daniel","password":"<senha>"}'
# devolve {"token": "...", "user": "daniel"} — Bearer stateless:
# token = base64url(user) + "." + sha256hex(user + ":" + passwordHash)

# 4) Sincronizar clientes e pagamentos do Asaas (base começa vazia)
curl -X POST https://hyperview-crm.hyperviewbrasil.workers.dev/api/sync/asaas \
  -H "Authorization: Bearer <token>"

# 5) Subir o frontend (se ainda não subiu — ver §3.3)
python3 deploy/upload_app.py
```

Depois disso, abra https://crm.expert360.com.br/ (ou o workers.dev),
faça login e confira: dashboard, lista de propostas, PDF de uma proposta,
link público (`/p/:token`) e aprovação pelo link.

## 6. E-mail — Cloudflare Email Sending (pendente)

O Worker tem o endpoint `POST /api/proposals/:id/send-email` (Bearer;
corpo `{to, subject, message}`) que gera o PDF da proposta e envia com
anexo via binding `send_email` de nome **`SEB`**
(`SEB.send({from, to, subject, text, attachments})`, sem importar
`cloudflare:email`). **NÃO está configurado na conta até 08/12/2026** —
sem o binding, o endpoint responde **503 claro** e a UI mostra o erro.
Para ativar, nesta ordem:

1. **Workers Paid (US$ 5/mês):** envio a destinatários arbitrários
   (clientes) exige o plano pago — 3.000 e-mails/mês incluídos, depois
   US$ 0,35/1.000. No plano gratuito só dá para enviar a endereços de
   destino verificados da própria conta (não serve para clientes).
2. **Binding `SEB` no Worker:** painel Cloudflare → Worker →
   Settings → Variables → Add binding → Email Sending, nome `SEB`
   (o `deploy_worker.py` preserva bindings existentes, então basta
   adicionar uma vez).
3. **Domínio remetente onboardado no Email Sending:** o remetente padrão
   é `contato@hyperview.com.br` (ou `settings.email_from`). O domínio
   precisa ser onboardado, com registros DNS sob
   `cf-bounce.<domínio>` (MX de bounce, SPF com
   `include:_spf.mx.cloudflare.net`, DKIM em
   `cf-bounce._domainkey.<domínio>`) e DMARC `p=reject` recomendado.
   **Atenção:** `hyperview.com.br` **não** estava entre as 4 zonas da
   conta em 07/12/2026 (`animexhologramas.com.br`, `dsieletro.com`,
   `expert360.com.br`, `gestaoaprovada.com.br`) — confirmar onde o
   domínio está antes de usar esse remetente, ou trocar
   `settings.email_from` para um domínio já onboardado.
4. A integração antiga do MailChannels acabou — não use tutoriais de
   MailChannels; o caminho atual é o Email Sending.

Limites conhecidos: ~50 destinatários/mensagem, 25 MiB por mensagem
(o PDF da proposta tem ~425 KiB).

## 7. Webhooks Asaas + Autentique (receptores separados)

Dois Workers separados recebem os webhooks e repassam ao CRM em segundos
via **Service Binding** (`env.CRM`) — um Worker buscando a URL
`workers.dev` de outro Worker devolve 404/1042, por isso o repasse usa
binding, nunca fetch para a URL pública. Autenticação do repasse:
`WEBHOOK_SECRET` compartilhado, definido nos três Workers.

| Receptor | Worker | KV | Validação | Repasse |
|---|---|---|---|---|
| Asaas | `asaas-webhook` | `asaas-webhook-events` (`66c7c28d…`) | header `asaas-access-token` contra KV `auth_token` | `POST /api/webhooks/asaas` |
| Autentique | `autentique-webhook` | `autentique-webhook-events` (`586c474c…`) | HMAC-SHA256 do header `x-autentique-signature` | `POST /api/webhooks/autentique` |

Cada receptor guarda os últimos 100 eventos no seu KV (GET lista os
eventos). Deploy:

```bash
python3 webhooks/deploy/deploy_webhooks.py
# publica os dois receptores e repassa o WEBHOOK_SECRET ao CRM,
# preservando os bindings. O segredo fica em
# webhooks/deploy/webhook_secret.txt (modo 600, fora do Git).
```

Registro dos webhooks nos painéis externos (feito uma vez; já existe em
produção — não recrie sem necessidade):

- **Asaas:** painel → Webhooks → criar apontando para
  `https://asaas-webhook.hyperviewbrasil.workers.dev`, 62 eventos,
  modo SEQUENTIALLY. Produção atual: id
  `b841d83b-27c0-49eb-ab44-4bde13c5a944`, nome "Dani - Asaas Webhook".
  Existe outro webhook antigo ("ZPRO", desativado) — **não mexer nele**.
  Atenção: o Asaas **não tem eventos de cliente** (a API rejeita
  `CUSTOMER_CREATED/UPDATED/DELETED/RESTORED` com 400) — por isso a
  sincronização de clientes é por reconciliação agendada, não por push.
- **Autentique:** painel → Webhooks → endpoint
  `https://autentique-webhook.hyperviewbrasil.workers.dev` com o Endpoint
  Secret guardado no KV do receptor (`hmac_secret`).

### Reconciliação de clientes (cron de 5 minutos)

Como o Asaas não emite eventos de cliente, um agendador chama a cada
5 minutos:

```
POST /admin/sync-asaas-customers
Header: x-admin-token: <ADMIN_TOKEN>
```

O Worker busca **todas** as páginas de clientes do Asaas, importa/atualiza
os vivos e — **só depois da lista completa sem erro** — marca
`deleted_at` nos clientes do CRM cujo `asaas_customer_id` sumiu (se a API
falhar no meio, **nada** é marcado). Para recriar o agendamento, use
qualquer scheduler que faça esse POST (Cron Trigger da Cloudflare num
Worker auxiliar, ou um cron externo). Estado verificado em 08/12/2026:
30 clientes visíveis no CRM = 30 clientes vivos no Asaas.

## 8. Verificação final (checklist)

```bash
curl https://hyperview-crm.hyperviewbrasil.workers.dev/api/health
# {"ok":true}
curl https://crm.expert360.com.br/api/health
# {"ok":true}

# Login + lista de propostas (com o Bearer devolvido pelo /api/auth/login)
curl https://hyperview-crm.hyperviewbrasil.workers.dev/api/proposals \
  -H "Authorization: Bearer <token>"

# Link público de uma proposta (sem auth — copie o token em
# GET /api/proposals/:id/public-link, com Bearer)
curl https://crm.expert360.com.br/p/<token>          # página pública, 200
curl https://crm.expert360.com.br/p/<token>/pdf      # PDF, 200, %PDF
curl https://crm.expert360.com.br/public/desenho-tecnico-hypertalk.jpg
# imagem do desenho, 200, image/jpeg

# Aprovação pelo link público (só Enviado; Aprovado é idempotente)
curl -X POST https://crm.expert360.com.br/p/<token>/approve
# {"ok":true,"status":"Aprovado","already":false}
```

E no navegador: login no CRM, dashboard com números, lista de propostas
com ações rápidas, modal do PDF com WhatsApp/copiar link/e-mail, e a
página pública no celular (menu Compartilhar + botão Aprovar).

## 9. Solução de problemas

| Sintoma | Causa provável / o que fazer |
|---|---|
| `GET /api/proposals/:id/pdf` direto no navegador dá 401 | Esperado: a rota exige header `Authorization: Bearer`, que o navegador não envia ao abrir um link. Use o link público `/p/:token` (abre sem login) ou baixe o PDF dentro do CRM. |
| Deploy "falha" por timeout | O `subprocess.run` inclui o tempo de espera pela aprovação do usuário no cartão. **Confira se o código novo está no ar** antes de concluir que falhou; re-rodar o deploy é idempotente. |
| `E2BIG` no deploy | Worker acima de 128 KiB de argv. Corte código ou comprima mais — nunca suba em pedaços pelo CLI. |
| Frontend antigo depois do upload | Cache de 300 s (`max-age=300`): hard refresh ou `?v=<novo>`. |
| Upload por HTTPS dá 403 | Upload direto só funciona no chat principal / sessão com egresso liberado; em segundo plano o túnel barra (403). |
| `urllib` com 403 no workers.dev | User-Agent padrão é barrado (bot protection) — use UA de navegador e retry com backoff. |
| Endpoints Asaas/Autentique dão 503 | Chave correspondente ausente no Worker — configure `ASAAS_API_KEY` / `AUTENTIQUE_API_KEY`. |
| Envio de e-mail dá 503 | Binding `SEB` ausente — ver §6. |
| Bindings sumiram depois do deploy | Versão antiga do `deploy_worker.py` fazia PUT de metadata parcial. A versão atual busca os bindings e os preserva (aborta se a leitura falhar). Nunca use PUT parcial. |
| Imagem do desenho quebrada no PDF/página | O KV guarda base64 — sirva decodificando com `b64ToBytes` (ver §3.2). |
| Link público 404 | Token inválido, proposta Arquivada, ou a coluna `public_token` ainda não existe no banco antigo (ver §2.3). |

## 10. O que NÃO está neste repositório (e por quê)

| Item | Motivo |
|---|---|
| `deploy/admin_token.txt` | Segredo do `/admin/*` e do `/upload` (modo 600). Gerado por `deploy_worker.py` se não existir. |
| `webhooks/deploy/webhook_secret.txt` | Segredo compartilhado dos webhooks (modo 600). |
| `RELATORIO.md` | Relatório de entrega com as **senhas iniciais** de `daniel`/`natan`. Fica só no computador local. |
| `deploy/worker.js` | **Gerado** por `build.py` — nunca edite à mão. |
| `deploy/__pycache__/`, `__pycache__/` | Cache do Python. |
| `data/`, `deploy/_cancelled/` | Dados e scripts de seed **cancelados** — o CRM começa vazio por decisão do dono (§2.4). |
| `*.muse-github-snapshot-sync.json` | Registro interno de sincronização com o GitHub (fica ao lado do repositório, fora dele). |

Tudo o mais — código completo do Worker, frontend, PDFs, webhooks, schema,
scripts de deploy e testes — está neste repositório.
