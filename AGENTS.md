# HyperCRM 2.0 — instruções para o agente (LLM)

> **Leia este arquivo inteiro antes de mexer no código.** Ele é o plano e o
> manual do sistema: o que o CRM faz, como é construído, como se publica e
> quais armadilhas já custaram horas de trabalho. Se uma instrução aqui
> conflitar com o que você "acha" que é o certo, siga este arquivo.

## 1. O que é o HyperCRM 2.0

CRM da **Hyperview** (locação de equipamentos holográficos para eventos:
HyperTalk, HyperHost, HyperBox, HyperBag/Mochila, Painel holográfico),
reconstruído do zero na **Cloudflare** (Workers + D1 + KV), sem migrar dados
do CRM antigo.

- **URL ao vivo:** https://hyperview-crm.hyperviewbrasil.workers.dev/ —
  também em **https://crm.expert360.com.br/** (domínio próprio, verificado
  08/12/2026: responde pelo Worker).
- **Conta Cloudflare:** `hyperview` (hyperviewbrasil@gmail.com),
  account id `5b78000e3fe10955fc11f191528ad19f`.
- **Worker:** `hyperview-crm` · **D1:** `hyperview-crm`
  (`bae49c55-b45d-4545-a431-44bfbb4b7819`) · **KV:** `hyperview-crm-assets`
  (`d35e613566d441119c2fd7ed6d0daa83`).
- **Usuários:** `daniel` e `natan` (senha inicial no relatório local
  `RELATORIO.md`, que **não** está neste repositório — ver §14).
- **Decisão fundadora:** a base começou **vazia**, por escolha do dono.
  Nada foi migrado do CRM antigo (Supabase/React). O CRM antigo continua
  existindo em `crm.hyperview.com.br` → `hypecrm.vercel.app` e não deve
  ser tocado por este projeto.

## 2. Arquitetura

```
Navegador ──► Worker hyperview-crm (workers.dev)
                 ├─ GET /            → serve app/index.html (do KV)
                 ├─ /api/*           → JSON API, auth Bearer (login)
                 ├─ /admin/*         → endpoints de automação (x-admin-token)
                 ├─ POST /upload    → recebe o frontend (chunks base64 → KV)
                 ├─ D1 (DB)         → todos os dados do CRM
                 ├─ KV (CRM_KV)     → frontend + ativos
                 └─ Service Binding env.CRM ← receptores de webhook
Receptores (Workers separados, pasta webhooks/)
  asaas-webhook ──► POST /api/webhooks/asaas
  autentique-webhook ──► POST /api/webhooks/autentique
APIs externas: Asaas (clientes/cobranças), Autentique (assinatura),
BrasilAPI (consulta de CNPJ).
```

- **Um único arquivo de backend:** `deploy/worker_src.js` (~72 KiB) contém
  TODA a API. Não existe servidor Node/Express: é um Worker ES Module.
- **Frontend:** um único `app/index.html` (~180 KiB, SPA em JS puro),
  servido do KV. Não há build de frontend.
- **PDFs:** gerados dentro do Worker por `lib/pdf.js` (motor próprio,
  sem dependências externas — o Worker não pode carregar libs de PDF).
- **Assinatura:** `lib/autentique.js` (GraphQL da Autentique).

## 3. Mapa de arquivos

```
AGENTS.md                  ← este arquivo (leia primeiro)
README.md                  ← visão curta da estrutura e do deploy
RELATORIO.md               ← NÃO ESTÁ NO GIT: relatório de entrega com as
                             senhas iniciais — fica só no computador local.
app/
  index.html               ← frontend completo (SPA). Sobe para o KV.
deploy/
  worker_src.js            ← CÓDIGO-FONTE do Worker (é aqui que se edita)
  worker.js                ← GERADO por build.py — nunca edite à mão
  build.py                 ← monta worker.js (worker_src + lib/), tira
                             comentários, minifica espaços, verifica o teto
                             de tamanho e roda node --check
  deploy_worker.py         ← publica o Worker (PUT script + PATCH settings
                             + POST subdomain). PRESERVA os bindings.
  upload_app.py            ← sobe app/index.html para o KV via POST /upload
  schema.sql               ← schema do D1 (tabelas do CRM)
  schema-corrections.md    ← notas de correções aplicadas ao schema
  smoke_test.js            ← testes contra o Worker local (143 testes)
  worker.test.mjs          ← testes unitários do Worker
  d1_migrate_deleted_at.py ← exemplo de migração D1 via API (coluna deleted_at)
  update_asaas_webhook_events.py ← utilitário (descobriu que o Asaas não tem
                             eventos de cliente — ver §8)
  infra.json               ← ids da infra (account, D1, KV) — sem segredos
  INFRA-SETUP.md           ← guia completo de infra: como criar D1 e KV
                             do zero (recriar tudo ou auditar o que existe)
  admin_token.txt          ← NÃO ESTÁ NO GIT: token do /admin/* (modo 600)
lib/
  pdf.js                   ← motor de PDF (contrato + proposta, tema ABNT)
  autentique.js            ← cliente GraphQL da Autentique
webhooks/                  ← receptores de webhook (Workers separados)
  asaas-webhook.js         ← valida asaas-access-token, guarda eventos em KV,
                             repassa pagamentos/clientes ao CRM
  autentique-webhook.js    ← valida HMAC-SHA256, guarda eventos em KV,
                             repassa documentos ao CRM
  evolution-webhook.js     ← receptor WhatsApp/Evolution API (não usado
                             para o CRM hoje; deploy separado)
  deploy/deploy_webhooks.py        ← publica os dois receptores e repassa o
                             WEBHOOK_SECRET ao CRM
  deploy/deploy_evolution_webhook.py
  deploy/webhook_secret.txt ← NÃO ESTÁ NO GIT: segredo compartilhado (600)
```

## 4. Fluxo de trabalho (como mexer e publicar)

1. **Edite sempre `deploy/worker_src.js`** (nunca `worker.js`) ou
   `app/index.html` ou `lib/*.js`.
2. **Build:** `python3 deploy/build.py` — gera `deploy/worker.js` e barra
   se passar do teto (ver §12).
3. **Teste:** `node deploy/smoke_test.js` — tem que dar **143/143 PASS**
   antes de qualquer deploy. Se adicionar comportamento, adicione testes.
4. **Deploy do Worker:** `python3 deploy/deploy_worker.py` (preserva os
   bindings e verifica no final).
5. **Deploy do frontend (só se `app/index.html` mudou):**
   `python3 deploy/upload_app.py`.
6. **Verifique ao vivo:** `GET /api/health` deve devolver `{"ok":true}` e
   a funcionalidade alterada deve ser testada no navegador ou via `curl`
   com o token correto. **Atenção ao cache:** o Worker serve o frontend
   com `Cache-Control: public, max-age=300` — depois de um upload, o
   navegador pode mostrar a versão antiga por até 5 minutos. Para
   verificar um upload, faça hard refresh (Ctrl+Shift+R) ou abra com
   `?v=<novo>` na URL.
7. **Ordem importa:** Worker novo + frontend antigo = botão novo sem
   endpoint ou endpoint novo sem botão. Quando mudar os dois, publique os
   dois na mesma sessão (ver §12, "deploy só no chat principal").

## 5. Módulos do CRM

- **Dashboard:** resumo em tempo real (propostas, contratos, financeiro).
- **Propostas:** criação com busca inteligente de cliente (digite 3+
  letras do nome ou o CNPJ com/sem máscara; sem resultado, aparece
  "Cadastrar novo cliente"), itens por diária (quantidade × diária × dias),
  desconto % sobre as diárias, deslocamento técnico global, produção,
  PDF de proposta (`GET /api/proposals/:id/pdf`, botão "Baixar PDF").
  **Lista (redesign 08/12/2026, mobile-first):** densidade clean
  corporate minimal (fonte menor, cabeçalho de coluna em maiúsculas,
  linhas mais baixas); cabeçalho da página **fixo** ao rolar
  (`.page-head-sticky`, abaixo do topbar); cada linha tem ações rápidas
  em ícones (ver PDF, editar, arquivar) + botão "Abrir" no desktop, e
  um menu "•••" no mobile que abre uma folha de ações (Abrir, Ver PDF,
  Editar, Arquivar). **Modal do PDF** (`proposalPdfModal`): renderiza o
  PDF num iframe grande, com Baixar PDF, WhatsApp (abre `wa.me` com o
  texto da proposta pronto + o **link público** da proposta, usando o
  WhatsApp do cliente quando há, ou sem número para escolher o contato),
  **Copiar link público** (copia a URL da página pública `/p/:token` —
  abre sem login; é o ÚNICO link compartilhável) e Enviar por
  e-mail (formulário Para/Assunto/Mensagem + PDF anexo, via
  `POST /api/proposals/:id/send-email` — ver §8 E-mail). Arquivar usa
  `DELETE /api/proposals/:id` (muda o status para Arquivado).
  **Link público (`GET /p/:token` e `GET /p/:token/pdf`, sem auth):**
  token aleatório de 32 hex por proposta (`proposals.public_token`,
  gerado na criação e por backfill ao pedir o link; coluna no
  `schema.sql` + migração preguiçosa no Worker — ALTER tolerante a
  "duplicate column", uma vez por isolado). **A página pública espelha o
  template aprovado do PDF (§10), seção por seção, na mesma ordem:**
  cabeçalho clean (logo em Zen Dots + `PROPOSTA COMERCIAL` com código e
  data, régua, dados fixos da empresa), card do cliente (único card,
  cinza), `SOBRE O PROJETO` (Local e Período no rodapé),
  `DETALHES DO INVESTIMENTO` (tabela + resumo à direita com
  `VALOR TOTAL`), caixa `CONDIÇÕES DE PAGAMENTO` (texto padrão 50/50),
  observação das unifilas, validade, contato, anexo com a **imagem
  oficial do desenho técnico** (servida por
  `GET /public/desenho-tecnico-hypertalk.jpg`, sem auth, direto do KV —
  sem ela, a página mostra só uma nota), `ESPECIFICAÇÕES TÉCNICAS` (11
  itens) e `OBSERVAÇÕES IMPORTANTES` (8 bullets). Botão "Baixar PDF" no
  topo e no fim; mobile-first (tabelas com rolagem horizontal, card do
  cliente empilha no celular). Usa o mesmo `hvBuildProposalModel` do
  PDF — valores idênticos; sem dados bancários e sem detalhar custos de
  viagem. **Menu Compartilhar + botão Aprovar (08/12/2026):** no topo,
  ao lado de "Baixar PDF", há **Compartilhar** (abre um menu com
  WhatsApp — `wa.me` com o texto da proposta pronto + o link público —,
  E-mail — `mailto:` com assunto e corpo prontos, abre o app de e-mail
  do cliente; NÃO há envio pelo servidor na página pública — e
  **Copiar link** — clipboard API com fallback; o menu é folha inferior
  no celular e dropdown no desktop, e fecha ao tocar fora, ao escolher
  uma opção ou com Esc) e **Aprovar proposta** (verde): chama
  `POST /p/:token/approve`, e em caso de sucesso baixa o PDF
  automaticamente e vira "✓ Proposta aprovada" (desabilitado); em caso
  de erro mostra a mensagem na página sem baixar nada. Se a proposta
  já estiver Aprovada ao carregar, o botão já nasce no estado aprovado.
  A aprovação **não cria contrato** — só muda o status para Aprovado. **Armadilha corrigida em 08/12/2026:** a primeira versão da
  página usava `it.product/it.quantity/it.daily_rate` (campos que não
  existem no modelo — o modelo tem `name/qty/daily/total`) e
  renderizava "undefined" na tabela de itens.
  Rotas autenticadas: `GET /api/proposals/:id/public-link` devolve
  `{url, pdf_url}` (gera o token se faltar) e
  `POST /api/proposals/:id/public-link/regenerate` gera um token novo
  (invalida o link antigo). **Atenção:** a rota autenticada
  `/api/proposals/:id/pdf` exige header `Authorization: Bearer` e NUNCA
  abre por navegação direta — não compartilhe essa URL.
- **Contratos:** abas Todos / Pendentes / Assinados; editor pré-preenchido
  a partir da proposta com pré-visualização do PDF ao vivo; envio para
  assinatura (Autentique); PDF do contrato (`GET /api/contracts/:id/pdf`);
  pré-visualização do PDF assinado; links de assinatura sem login no painel
  (botão "🔗 Link" na lista e "Copiar link" por signatário); status da
  assinatura atualizado por polling (30 s) e por webhook.
- **Financeiro:** cobranças e pagamentos sincronizados do Asaas; despesas
  por evento (transporte, hospedagem, alimentação, produção, outros).
- **Faturas e NFS-e:** fatura 50/50 com bloco bancário; preparação da
  NFS-e (tomador, CNPJ, valor, NBS 111019000, código 99.04.01,
  competência = data do evento); banner da regra fiscal:
  antes de 01/01/2027 NÃO se emite NFS-e para locação (STF Súmula Vinculante
  31); a partir de 01/01/2027 NFS-e OBRIGATÓRIA (LC 214/2025, art. 60);
  rotina guiada em 4 passos para o Emissor Nacional (login gov.br, sem
  pedir senha dentro do app); arquivo de notas emitidas com busca/filtros.
- **Agenda:** eventos futuros com cidade, produtos e contagem regressiva.
- **Clientes:** cadastro único por CNPJ (validação + bloqueio de duplicata),
  consulta automática de CNPJ (BrasilAPI, `GET /api/cnpj/:cnpj`), criação
  bidirecional com o Asaas (criar no CRM cria o cliente no Asaas e guarda
  `asaas_customer_id`), badge de status de sincronização.
- **Acerto entre Sócios:** seleciona contratos por checkbox; líquido =
  valor − imposto de cada contrato − custos do evento − reembolsos;
  divide por 2 (Daniel e Natan); cadastro de reembolsos; fechamento
  com histórico.
- **Configurações:** sugestão de alíquota do Simples (só sugestão, nunca
  aplicada automaticamente), troca de senha, dados da empresa.
- **Design:** mobile-first (barra inferior de navegação; sidebar a partir
  de 1024 px); paleta grafite/slate + verde-esmeralda e âmbar escuro
  (**sem azul-claro com texto branco**; contraste ≥ 4,5:1); temas claro e
  escuro; listas com busca, filtros, ordenação e contadores. No desktop o
  menu lateral é **fixo** (`position:fixed`, não some ao rolar) e
  **recolhível** (botão ☰ no topbar ou "Recolher menu" no fim do menu;
  vira trilho só de ícones, persiste em `localStorage hv_sb_collapsed`).
  Densidade compacta no desktop (fonte base 14 px, linhas de lista mais
  baixas, botões com sombra suave e elevação no hover). A área de
  Contratos usa os componentes do ERP (Archivo, raio 18 px, abas em
  pílula, KPIs clicáveis, linhas divide-y) **mas com as cores do tema
  do CRM** — o ciano/azul-marinho do ERP foi removido em 08/12/2026
  (todos os tokens `--erp-*` derivam das variáveis do tema).

## 6. Modelo de dados (D1 — `deploy/schema.sql`)

Tabelas: `clients`, `proposals`, `contracts`, `invoices`, `payments`,
`expenses`, `settlements`, `reimbursements`, `settings`,
`fiscal_documents`.

Pontos que um agente precisa saber:

- `clients`: `asaas_customer_id` liga o cliente ao Asaas;
  `deleted_at TEXT` — **soft-delete**: cliente excluído no Asaas some da
  lista (`WHERE deleted_at IS NULL`) mas propostas/contratos/pagamentos
  dele continuam intactos. `getClient` por id NÃO filtra `deleted_at`
  (o detalhe da proposta precisa resolver o cliente mesmo depois de
  excluído). Clientes sem `asaas_customer_id` (ex.: teste local) nunca
  são marcados pela reconciliação.
- `proposals`: numeração `PROP-2026-NNNN` (max+1); `status`
  (Rascunho/Enviado/Aprovado/Arquivado); itens com diária, quantidade e
  dias; `discount_percent` sobre as diárias; `deslocamento_tecnico`
  (valor global — ver §13); `production_cost`; `tax_rate`;
  `public_token TEXT` (token do link público, 32 hex, único — ver §5).
- `contracts`: numeração `CONT-2026-NNNN` (max+1, **nunca** COUNT —
  COUNT repete códigos após exclusões); `signature_state` (JSON com o
  estado por signatário, vindo do webhook da Autentique); `signed_at`;
  `autentique_document_id`.
- `payments`: espelho das cobranças do Asaas (`asaas_payment_id` único);
  `status` (PENDING/RECEIVED/OVERDUE...).
- `settings`: chave/valor (`tax_rate_suggestion`, senhas `user_*_password`
  como sha256 hex — ver §14).

## 7. API (rotas principais)

Base: `https://hyperview-crm.hyperviewbrasil.workers.dev/`

Autenticação: `POST /api/auth/login` devolve Bearer; quase todas as rotas
`/api/*` exigem o token. Rotas `/admin/*` usam o header `x-admin-token`
(token de `deploy/admin_token.txt`) — o cron de sincronização não tem
login de usuário, por isso existe esse token separado.

```
GET  /api/health
POST /api/auth/login
GET  /api/dashboard
GET  /api/clients | POST /api/clients | GET/PUT/DELETE /api/clients/:id
POST /api/clients/:id/sync-asaas
GET  /api/cnpj/:cnpj
GET  /api/proposals | POST /api/proposals | GET/PUT/DELETE /api/proposals/:id
GET  /api/proposals/:id/pdf | POST /api/proposals/:id/send-email
GET  /api/proposals/:id/public-link | POST /api/proposals/:id/public-link/regenerate
GET  /p/:token (página pública da proposta, sem auth) | GET /p/:token/pdf (PDF público, sem auth)
POST /p/:token/approve (aprova a proposta — só Enviado; Aprovado idempotente; Rascunho/Arquivado → 409; sem auth; não cria contrato)
GET  /public/desenho-tecnico-hypertalk.jpg (JPEG do desenho técnico do KV, sem auth; 404 sem a imagem no KV)
GET  /api/contracts | POST /api/contracts | GET/PUT/DELETE /api/contracts/:id
GET  /api/contracts/:id/pdf | GET /api/contracts/:id/preview
POST /api/contracts/:id/send-signature
GET  /api/contracts/:id/signature-status | GET /api/contracts/:id/signature-link
GET  /api/contracts/:id/signed-pdf | GET /api/contracts/:id/invoice-data
POST /api/webhooks/autentique | POST /api/webhooks/asaas   (segredo compartilhado)
GET  /api/fiscal-documents | POST | GET/PUT/DELETE /api/fiscal-documents/:id
GET  /api/invoices | POST /api/invoices | GET /api/invoices/:id
GET  /api/payments
GET  /api/expenses | POST | DELETE /api/expenses/:id
POST /api/sync/asaas                    (sync manual, exige login)
GET  /api/settlements/preview | POST /api/settlements
POST /api/settlements/:id/close | GET /api/settlements/:id
GET  /api/settings | PUT /api/settings
POST /admin/sync-asaas-customers        (só clientes; usado pelo cron)
GET  /admin/counts
POST /upload                            (frontend → KV; token de upload)
```

## 8. Integrações — e as limitações que você precisa conhecer

### Asaas (produção: `api.asaas.com/v3`)

- **Sync manual** (`POST /api/sync/asaas`): importa/atualiza clientes e
  pagamentos. **Sync de clientes** (`POST /admin/sync-asaas-customers`):
  só clientes, para o cron.
- **O Asaas NÃO tem eventos de webhook de cliente.** Verificado na
  documentação oficial (não existe a categoria Clientes) e na prática: um
  PUT para adicionar `CUSTOMER_CREATED/UPDATED/DELETED/RESTORED` ao
  webhook de produção foi rejeitado com `400 — "O evento
  [CUSTOMER_CREATED] é inválido"`. **Não tente re-adicionar esses eventos.**
  Por isso a sincronização de clientes é por **reconciliação agendada**
  (ver §9), não por push.
- **A API do Asaas NÃO tem exclusão de cliente.** Cliente de teste só se
  apaga no painel do Asaas.
- **Pagamento de boleto / Pix via API está BLOQUEADO**: a chave de API não
  tem a permissão de saque/pagamento de contas (o Asaas classifica o
  pagamento de boleto como saque). Só libera ativando no painel do Asaas
  (Minha Conta > Integrações, na chave). Não tente de novo até o dono
  confirmar que ativou. Pagamentos de produção mexem com dinheiro real:
  só com confirmação explícita de valor, destinatário e chave Pix.
- Webhook de produção registrado ("Dani - Asaas Webhook", 62 eventos,
  SEQUENTIALLY). Existe outro webhook antigo ("ZPRO", desativado) — **não
  mexer nele**.

### Autentique (GraphQL, Bearer API key)

- Criação de documento para assinatura (upload multipart; `sandbox` é
  argumento de nível superior, não campo de `DocumentInput`).
- Assinatura com posições validadas (Hyperview x15/y40, cliente x60/y40,
  rubricas scale 1.0). Campo de posição chama-se `element`.
- `createLinkToSignature(public_id)` gera link de assinatura sem login.
- Webhook valida HMAC-SHA256 do header `x-autentique-signature`.
- Envio real de documento para assinatura em produção exige confirmação
  explícita do destinatário e do documento.

### BrasilAPI

- `GET /api/cnpj/:cnpj` consulta dados cadastrais para preencher o
  formulário de cliente automaticamente.

### E-mail — Cloudflare Email Sending (envio da proposta com PDF anexo)

- **Como funciona:** o Worker tem o endpoint
  `POST /api/proposals/:id/send-email` (Bearer; corpo `{to, subject,
  message}`) que gera o PDF da proposta e envia com anexo via binding
  `send_email` de nome **`SEB`**, usando a API estruturada
  (`SEB.send({from, to, subject, text, attachments})` — sem importar
  `cloudflare:email`). Anexo em base64, limite de 25 MiB por mensagem
  (o PDF da proposta tem ~425 KiB). Remetente: settings `email_from`,
  ou `contato@hyperview.com.br`. Sem o binding, o endpoint responde
  **503 claro** ("Envio de e-mail não configurado…") — nada é enviado
  e a UI mostra o erro. O `fetch` do Worker copia `env.SEB` para
  `globalThis.SEB` como os outros bindings.
- **O que falta para funcionar de verdade (NÃO configurado na conta
  até 08/12/2026 — não invente que está funcionando):**
  1. **Workers Paid (US$ 5/mês):** envio a destinatários arbitrários
     (clientes) exige o plano pago — 3.000 e-mails/mês incluídos, depois
     US$ 0,35/1.000. No plano gratuito só dá para enviar a endereços
     de destino verificados da própria conta (não serve para clientes).
     Verificar o plano de Workers da conta antes de prometer o envio.
  2. **Binding SEB no Worker:** adicionar o binding `send_email` de
     nome `SEB` (painel Cloudflare: Worker → Settings → Variables →
     Add binding → Email Sending; ou via API). O `deploy_worker.py`
     preserva bindings existentes, então basta adicionar uma vez.
  3. **Domínio remetente onboardado no Email Sending:** o remetente
     (`contato@hyperview.com.br` por padrão) precisa ser de um domínio
     onboardado — o Cloudflare cria registros DNS sob
     `cf-bounce.<domínio>` (MX de bounce, SPF com
     `include:_spf.mx.cloudflare.net`, DKIM em
     `cf-bounce._domainkey.<domínio>`) e recomenda DMARC `p=reject`.
     **Atenção:** `hyperview.com.br` NÃO estava entre as 4 zonas da
     conta em 07/12/2026 (animexhologramas.com.br, dsieletro.com,
     expert360.com.br, gestaoaprovada.com.br) — confirmar onde o
     domínio está e onboarding/DNS antes de usar esse remetente; ou
     trocar `settings.email_from` para um domínio já onboardado.
  4. **Integração antiga do MailChannels acabou** — não use tutoriais
     de MailChannels; o caminho atual é o Email Sending.
- **WhatsApp (modal do PDF):** abre `wa.me` com o texto da proposta
  pronto + o **link público** (`/p/:token`, abre sem login) — o cliente
  abre a proposta e baixa o PDF por lá. O PDF **não**
  vai como anexo por link — o usuário baixa o PDF e anexa na conversa,
  ou usa "Copiar link público". Envio direto pelo
  Evolution API (instâncias t4_SP/t4_Caxias) é opção futura, não
  implementada — confirmar com o dono antes.

## 9. Webhooks e sincronização em tempo real

### Receptores (`webhooks/`)

Dois Workers que recebem os webhooks e repassam ao CRM em segundos via
**Service Binding** (`env.CRM`) — um Worker buscando a URL `workers.dev`
de outro Worker devolve 404/1042, por isso o repasse usa binding, nunca
fetch para a URL pública. Autenticação do repasse: `WEBHOOK_SECRET`
compartilhado (ver `webhooks/deploy/webhook_secret.txt`, modo 600),
definido nos três Workers.

- `asaas-webhook`: valida `asaas-access-token` (em KV `auth_token`),
  guarda os últimos 100 eventos em KV, repassa pagamentos ao CRM
  (`POST /api/webhooks/asaas`) e eventos de cliente (`body.customer`) —
  estes últimos são **fallback**: o Asaas nunca os envia hoje, mas o
  repasse já está pronto caso um dia passe a enviar.
- `autentique-webhook`: valida HMAC-SHA256, guarda os últimos 100 eventos
  em KV, repassa documentos ao CRM (`POST /api/webhooks/autentique`).
  O CRM confere o documento na API da Autentique e atualiza
  `contracts.signature_state` (e `signed_at` + status quando finalizado).

Deploy: `python3 webhooks/deploy/deploy_webhooks.py` (publica os dois e
repassa o `WEBHOOK_SECRET` ao CRM, preservando os bindings).

### Sincronização de clientes (reconciliação a cada 5 minutos)

Como o Asaas não emite eventos de cliente (§8), um cron chama a cada 5 min
`POST /admin/sync-asaas-customers` (header `x-admin-token`). O Worker:

1. Busca **todas** as páginas de clientes do Asaas.
2. Importa/atualiza os vivos (upsert por `asaas_customer_id` ou CNPJ).
3. **Só depois da lista completa sem erro**, marca `deleted_at` nos
   clientes do CRM cujo `asaas_customer_id` não está na lista viva — se a
   API do Asaas falhar no meio, **nada** é marcado (nunca apague com base
   numa lista incompleta).
4. Devolve `{clientes_atualizados, clientes_criados, clientes_excluidos,
   pagamentos_importados, criados[], excluidos[]}` (com razão social e
   CNPJ, para o cron avisar o que mudou).

Estado verificado em 08/12/2026: 30 clientes visíveis no CRM = 30 clientes
vivos no Asaas. A primeira reconciliação removeu 4 clientes já excluídos
no Asaas (D & E Camisaria Ltda e dois "TESTE CRM 2.0 - APAGAR").

## 10. PDFs (`lib/pdf.js`)

- Motor próprio de PDF (sem dependências), tema Hyperview: faixa
  azul-marinho no topo com logo e contato, caixas com borda esquerda,
  tabelas, rodapé com marca. Formatação ABNT (NBR 14724): margens
  esquerda/topo 3 cm, direita/baixo 2 cm; espaçamento 1,5; recuo de
  primeira linha 1,25 cm; texto justificado; 6 pt após parágrafos.
- **PDF de contrato:** título `INSTRUMENTO PARTICULAR DE CONTRATO DE
  LOCAÇÃO` — "prestação de serviços" foi removida do título a pedido do
  dono (permanece só no corpo). Blocos LOCADORA/LOCATÁRIA, cláusulas,
  tabela de parcelas, grade bancária, página de assinatura com resumo do
  contrato e testemunhas.
- **PDF de proposta — template aprovado em 08/12/2026 (dono, artefato
  `template-proposta-crm-2`, 3 páginas):** pág. 1 com cabeçalho clean e
  compacto, sem caixas (logo `hyperview` + `PROPOSTA COMERCIAL` com
  código e data, régua fina, duas linhas com os dados fixos da empresa);
  card do cliente (o único card, cinza, com razão social em destaque,
  CNPJ e A/C — Contato; cresce na vertical conforme o conteúdo);
  caixa SOBRE O PROJETO em largura total (Local e Período no rodapé);
  tabela de itens (descrição, qtd., diária, subtotal = qtd. × diária ×
  diárias) + resumo à direita (subtotal, deslocamento técnico global,
  produção e desconto quando houver, VALOR TOTAL); caixa de pagamento
  com o texto padrão fixo (50% de sinal + 50% até o dia anterior à
  montagem; formas PIX, fatura ou cartão); observação das unifilas
  (por conta do CONTRATANTE — a Hyperview NÃO fornece) e validade
  (`valid_until`, ou dias a partir da emissão). Nas págs. 2+ só o
  cabeçalho corrido: barra cinza `Hyperview Marketing e Eventos` +
  código (nunca repetir "PROPOSTA COMERCIAL"). Pág. 2: anexo com a
  IMAGEM oficial do desenho técnico do HyperTalk, buscada do KV em
  tempo de requisição (`app/desenho-tecnico-hypertalk.jpg`, binding
  `CRM_KV`, namespace `hyperview-crm-assets`) e embutida como XObject
  JPEG (DCTDecode, sem re-encodar; dimensões pelo marcador SOF em
  `hvJpegSize`). Pág. 3: lista única tabelada Item | Descrição com 11
  itens (2 ventiladores, Ø 100 cm, 4 hastes com LEDs, projeção
  179 × 80 cm, suporte 140 cm, base 60 × 60 cm, 6 unifilas em hexágono
  ou 4 com parede, consumo 200W 127V/220V bivolt, tomada a no máximo
  1 m, isolamento por conta do contratante) + caixa de observações.
  **Sem grade bancária** na proposta (o contrato mantém a sua), sem
  stablecoins, sem aceite, sem mapa de placeholders e sem texto
  justificado (tudo à esquerda). Recuo superior de 18 mm
  (`doc.topMargin = 51.02`; o contrato mantém 3 cm ABNT). **Fallback:**
  se o KV não tiver a imagem, o anexo usa o desenho vetorial atual
  (`hvDrawHypertalkFront`, com as cotas antigas 178/144/190 cm) —
  nunca quebra nem deixa página vazia. **Mapeamento dos campos:**
  código, emissão (`created_at`), cliente (razão social, CNPJ com
  máscara, contato = `contact_person` da proposta ou contato do
  cliente), descrição/local/datas do evento, diárias calculadas,
  itens (`product`, `quantity`, `daily_rate`), deslocamento
  (`travel_costs`, global, nunca detalhado), produção
  (`production_costs`), desconto, total, sinal/restante (50/50),
  limite do restante (`start_date` − 1 dia), validade
  (`valid_until`). O anexo vai em **toda** proposta. **Limites do
  escritor:** só Helvetica (sem Zen Dots/Inter); caracteres fora do
  WinAnsi viram `?` — usar `-` (não `−`) e `~` (não `≈`). Upload da
  imagem: `python3 deploy/upload_tech_image.py` (usa POST /upload do
  Worker; a chave precisa começar com `app/`).
- **Atenção — bug conhecido:** os totais de itens do PDF de contrato são
  quantidade × diária, sem multiplicar pelos dias do evento, enquanto os
  totais gravados incluem os dias. Em contratos de vários dias, as linhas
  podem não somar o total do contrato. Corrigir quando mexer no PDF de
  contrato.

## 11. Deploy — leia com atenção, aqui moram as armadilhas

- **Teto de tamanho:** o Worker precisa caber em **120 KiB** (gate do
  `build.py`) e o CLI da Cloudflare aceita **no máximo 128 KiB por
  argumento** (`--arguments-json`, um elemento argv; acima disso dá
  `E2BIG`). O `build.py` já economiza: descarta comentários de linha e a
  indentação no início da linha fora de strings/templates, e roda
  `esbuild --minify` (desde 08/12/2026 — antes era só
  `--minify-whitespace`; a troca foi validada com o smoke test 96/96 e
  liberou ~21 KiB: 122.593 → 100.744 bytes). Em 08/12/2026 o Worker
  estava em **118,1 KiB** (120.969 bytes) com o endpoint de e-mail, o
  link público, a página pública redesenhada, o menu Compartilhar e o
  botão Aprovar — folga de só ~1,9 KiB até o gate. **Futuras adições
  exigirão cortes** (menu + aprovar custaram ~5 KiB; o CSS dos botões de
  ação já foi compactado compartilhando a base em `.actions button`).
  Se estourar, a saída é remover código ou comprimir mais, nunca
  "dar um jeito" subindo em pedaços pelo CLI.
- **O código vai dentro de um template literal (crases)** no snippet JS
  passado ao CLI — aspas e quebras de linha não precisam de escape dentro
  de crases, o que economiza ~6 KiB de argv. O builder escapa `\`, `` ` ``
  e `${` por segurança. O limite real a vigiar é o argv
  (`len(json.dumps(...))`), não só o tamanho do `worker.js`.
- **Deploy preserva bindings:** `deploy_worker.py` busca os bindings
  atuais e os mantém (aborta se a leitura falhar; verifica depois do
  deploy). Nunca faça PUT de metadata parcial — uma versão antiga do
  script apagava `ASAAS_API_KEY` e `AUTENTIQUE_API_KEY` a cada deploy.
  As chaves hoje estão como variáveis `plain_text` no Worker; o ideal é
  convertê-las em secrets de verdade (pendente).
- **Deploy/upload SÓ funcionam no chat principal:** o upload direto por
  HTTPS é barrado em sessões de segundo plano (403 do túnel) e o deploy
  via CLI precisa dos cartões de aprovação do usuário. Deploy de Worker +
  upload de frontend têm que rodar juntos, na mesma sessão — senão o CRM
  fica com Worker novo e frontend antigo (endpoint existe, botão não).
- **Timeout de aprovação:** o `subprocess.run` dos scripts inclui o tempo
  de espera pela aprovação do usuário no cartão (600 s no `run_cf`). Se o
  usuário demorar a aprovar, o comando estoura o timeout mesmo com a
  aprovação concedida. **Se um deploy "falhar" por timeout, confira se o
  código novo está no ar** (ex.: o endpoint de sync devolve os campos
  novos) antes de concluir que falhou; re-rodar o deploy é idempotente.
- **Ordem para arquivo NOVO no hub de documentos (não neste repo, mas
  vale o registro):** primeiro republicar o Worker e só depois subir o
  arquivo — o endpoint de upload só aceita chaves que já estão no mapa
  do Worker publicado.
- **`urllib` com User-Agent padrão é barrado** pelos domínios workers.dev
  (403, bot protection) — use User-Agent de navegador e retry com
  backoff (as conexões caem de vez em quando; os PUTs são idempotentes).
- **KV guarda texto base64, não bytes:** ao servir qualquer coisa do KV
  como binário, decodifique com `b64ToBytes` — `DOCS.get(key,
  "arrayBuffer")` devolve os bytes do texto base64 e o navegador não
  decodifica a imagem.

## 12. Testes

- `node deploy/smoke_test.js` — **143 testes, todos precisam passar**
  antes do deploy. Cobre rotas, PDFs, webhooks (incl. eventos de cliente),
  reconciliação de exclusão/restauração, auth do endpoint admin, sync
  manual, envio de e-mail da proposta (503 sem SEB, 400/404/401, anexo
  PDF), arquivamento de proposta e **link público** (página e PDF sem
  auth, token inválido → 404, arquivada → 404, regenerate invalida o
  token antigo, backfill de proposta sem token, **página espelhando o
  template do PDF** — seções na ordem, item com nome certo e sem
  "undefined", pagamento 50/50 com texto padrão, validade,
  especificações, Baixar PDF no topo e no fim — e **rota pública da
  imagem**: 200 + image/jpeg com o JPEG do KV, 404 sem ele, nota na
  página quando falta a imagem — e **menu Compartilhar + aprovar**:
  página traz Compartilhar (wa.me com o link público, mailto com o
  assunto, Copiar link) e o botão Aprovar; aprovar Enviado → 200 +
  status Aprovado no banco + segunda chamada idempotente; token
  inválido → 404; Rascunho → 409; Arquivada → 409; página de proposta
  aprovada mostra o estado aprovado). O `ALTER TABLE clients ADD COLUMN deleted_at` do teste é
  tolerante (roda mesmo se a coluna já existir).
- `node deploy/worker.test.mjs` — testes unitários do Worker.
- **Teste ao vivo depois do deploy:** crie uma proposta de teste, baixe
  o PDF e confira os valores; depois arquive/exclua o teste. Não deixe
  dado de teste no CRM de produção.

## 13. Regras de negócio e convenções (decisões do dono — não "melhore")

- **Nome da empresa é uma palavra só: Hyperview / HYPERVIEW**, nunca
  "Hyper View". Para o CNPJ **49.904.720/0001-70**, use
  **HYPERVIEW MARKETING E EVENTOS** uniformemente em contratos, propostas
  e faturas (não "Hyperview Hologramas Ltda."). Site: www.hyperview.com.br.
- **Produto é Hypertalk / HyperTalk** (não "Hypertlak" nem as variantes
  que aparecem no CRM antigo). Preço de venda a partir de R$ 75.000,00;
  diária típica de locação ~R$ 12.900,00.
- **Custos em orçamento:** nunca mostrar valores separados de passagem,
  hotel, Uber ou alimentação — **somente um valor global chamado
  "deslocamento técnico"**. Nunca exiba detalhes de custos nos orçamentos.
- **Pagamento:** 50% do valor da proposta para reservar a data e o
  restante até o dia anterior à montagem do evento.
- **Unifilas** (isolamento do projetor Hypertalk) são responsabilidade
  do **contratante** (cliente) — a Hyperview NÃO fornece nem instala as
  unifilas; diga isso nas propostas, contratos e faturas (correção do
  dono em 08/12/2026, revogando a regra de 07/12/2026 que dizia o
  contrário). Isolamento padrão: 6 unifilas em hexágono em área livre,
  4 unifilas com parede no fundo.
- **Bloco de assinatura de contrato:** sempre preencher data e cidade —
  data é a data da assinatura (hoje, quando o contrato é gerado), cidade
  é a cidade do cliente. Nunca deixar "______, ______ de
  ______________________ de __________" em branco.
- **Numeração:** proposta e contrato usam max+1 (nunca COUNT).
- **Layout de proposta:** precisa parecer profissional; fonte Zen Dots
  para o logo Hyperview onde o sistema de geração suportar (o gerador de
  PDF do Worker usa Helvetica e reproduz o tema aprovado estruturalmente).
  O app já carregava Zen Dots no logo; a página pública `/p/:token`
  passou a carregar Zen Dots do Google Fonts em 08/12/2026 (o PDF
  continua em Helvetica — o gerador não embute fontes).
- **Mensagem de WhatsApp para o cliente** fica separada, pronta para
  copiar — nunca dentro do PDF da proposta/fatura.
- **Banco (contratos/faturas):** Banco 461 – Asaas I.P S.A, Agência 0001,
  Conta 6637857-1, Conta de Pagamento, HYPERVIEW MARKETING E EVENTOS,
  CNPJ 49.904.720/0001-70.
- **Empresas:** 49.904.720/0001-70 = C. D. B. JARDIM LTDA (Hyperview
  Marketing e Eventos, Caxias do Sul/RS); 52.814.840/0001-91 = HYPERVIEW
  HOLOGRAMAS LTDA (São Paulo/SP). O site mostra o segundo CNPJ e os
  contratos usam o primeiro — divergência conhecida, não resolvida.
- **Produtos e diárias medianas (CRM antigo, 07/12/2026):** Hypertalk
  R$ 12.900,00; HyperHost / Painel 2x1m R$ 12.900,00; Painel holográfico
  R$ 12.900,00; Hyperbox R$ 4.500,00; Mochila / Hyperbag R$ 1.790,00.

## 14. Segurança — o que nunca vai para o GitHub

- **Nunca commitar:** `deploy/admin_token.txt`, `webhooks/deploy/
  webhook_secret.txt`, `RELATORIO.md` (tem as senhas iniciais de
  `daniel`/`natan`), tokens de upload, `__pycache__/`, `data/_cancelled/`
  (dados de seed cancelados). O `.gitignore` deste repo já bloqueia tudo
  isso — confira antes de cada push.
- **Nunca colar senhas, chaves de API ou certificados no chat.** Use o
  fluxo de entrada segura. Nunca repita valores de credenciais em
  respostas, relatórios ou arquivos.
- **Pendências de segurança (08/12/2026, não confirmadas):** trocar as
  senhas iniciais `daniel`/`natan`; converter as variáveis `plain_text`
  (Asaas/Autentique) do Worker em secrets; girar a chave de produção do
  Asaas e o `ADMIN_TOKEN` (o dono colou as variáveis do Worker no chat em
  08/12/2026, expondo os valores); girar/desativar a chave `service_role`
  legada do Supabase (exposta numa captura de tela em 07/12/2026);
  atualizar a credencial salva do Daniel no CRM (a salva foi rejeitada
  em 08/12/2026 — estava desatualizada).

## 15. Estado atual e próximos passos (08/12/2026)

**Pronto e verificado ao vivo:** todos os módulos do §5; PDFs de contrato
e proposta (a proposta no template aprovado de 08/12/2026, ver §10,
3 páginas, com a imagem oficial do desenho técnico no anexo — implementado
e testado localmente em 08/12/2026: `smoke_test.js` 85/85, PDF da Greenew
(PROP-2026-0201, R$ 32.040,00) conferido página a página nos dois
caminhos do anexo — com a imagem do KV e com o desenho vetorial de
fallback; **falta subir a imagem ao KV, publicar o Worker e subir o
código ao GitHub**); assinatura via Autentique (fluxo completo testado com
documento sandbox, contrato migrado para Assinados automaticamente);
webhooks Asaas + Autentique repassando ao CRM em segundos; sync de
clientes por reconciliação a cada 5 min (cron `sync-clientes-asaas`);
sync manual; consulta de CNPJ; acerto entre sócios; faturas/NFS-e com a
regra de 2027.

**Página pública redesenhada (08/12/2026, noite — PUBLICADA e verificada
ao vivo):** `GET /p/:token` espelha o template aprovado do PDF (§10),
seção por seção, na mesma ordem — cabeçalho clean, card do cliente,
SOBRE O PROJETO, itens + resumo, pagamento 50/50, unifilas, validade,
anexo com a imagem oficial do desenho técnico (rota pública
`GET /public/desenho-tecnico-hypertalk.jpg`, sem auth, direto do KV; sem
a imagem, a página mostra só uma nota) e as especificações +
observações. Usa o mesmo `hvBuildProposalModel` do PDF. Corrigido um bug
da primeira versão da página: a tabela de itens renderizava "undefined"
(usava `it.product/it.quantity/it.daily_rate`, que não existem no
modelo). Build **115.985 bytes (113,3 KiB)**, `smoke_test.js` **130/130
PASS** (+12 testes) e verificação ao vivo na PROP-2026-0001 (página 200
com todas as seções na ordem, imagem 200 com JPEG válido, PDF 200
inalterado). GitHub: commit `47ac5aaf`.

**Menu Compartilhar + botão Aprovar na página pública (08/12/2026,
noite — PUBLICADO e verificado ao vivo):** botão "Compartilhar" no topo
(WhatsApp via `wa.me` com o texto pronto + link público, E-mail via
`mailto:`, Copiar link com fallback; folha inferior no celular, dropdown
no desktop) e botão "Aprovar proposta" que chama
`POST /p/:token/approve` (só Enviado; Aprovado idempotente;
Rascunho/Arquivado → 409) e baixa o PDF automaticamente em caso de
sucesso. Não cria contrato e não há envio de e-mail pelo servidor na
página pública (vetor de abuso). Build **120.969 bytes (118,1 KiB)**,
`smoke_test.js` **143/143 PASS** (+13 testes) e verificação ao vivo na
PROP-2026-0001 (página com menu + estado aprovado, `POST /p/:token/approve`
200 `{"ok":true,"status":"Aprovado","already":true}`, token inválido 404,
PDF 200). **Atenção:** o POST de aprovar ao vivo levou ~51 s numa
chamada logo após o deploy (e uma anterior estourou o timeout de 30 s
do curl) — pode ser cold start; observar a latência. **Folga de só
~1,9 KiB até o gate de 120 KiB (ver §11).**

**Pendente / roadmap:**

- E-mail real (Workers Paid, binding SEB, domínio remetente onboardado —
  ver §8).
- Trocar as senhas iniciais `daniel`/`natan` (ver §14).
- Domínio próprio: `crm.expert360.com.br` já aponta para o Worker
  (verificado 08/12/2026 — devolve o 401 do próprio CRM); o
  `crm2.hyperview.com.br` ainda não existe.
- Verificação mobile da página de Contratos (~390 px; desktop verificado).
  A lista de propostas foi redesenhada mobile-first em 08/12/2026
  (menu "•••", cabeçalho fixo, modal de PDF adaptado), mas a
  verificação visual num celular real também está pendente.
- Verificação visual explícita do "Salvar e pré-visualizar PDF" do editor
  de contratos.
- Corrigir o bug dos totais de itens do PDF de contrato (§10).
- Migrar o uso do CRM antigo para este somente quando o dono decidir.
- Converter as variáveis plain_text em secrets (§14).

## 16. Como trabalhar neste repositório (resumo para o agente)

1. Leia este `AGENTS.md` e o `README.md`.
2. Antes de mudar comportamento, rode `node deploy/smoke_test.js` e
   anote o resultado — é a sua linha de base.
3. Faça a mudança no menor arquivo possível (`worker_src.js` para API,
   `app/index.html` para frontend, `lib/*.js` para PDF/Autentique).
4. Rode `python3 deploy/build.py` e `node deploy/smoke_test.js` de novo.
   Se o build estourar o teto de 120 KiB, não suba — remova ou comprima.
5. Publique com `deploy_worker.py` (+ `upload_app.py` se o frontend
   mudou) **na mesma sessão do chat principal** e verifique ao vivo.
6. Atualize este `AGENTS.md` quando aprender algo que o próximo agente
   precisaria saber (uma armadilha, uma decisão, um limite novo).
7. Nunca commite segredos (§14). Nunca apague dado real de produção sem
   ordem explícita do dono. Pagamento real só com confirmação explícita.
