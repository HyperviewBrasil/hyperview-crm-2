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

- **URL ao vivo:** https://hyperview-crm.hyperviewbrasil.workers.dev/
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
  smoke_test.js            ← testes contra o Worker local (71 testes)
  worker.test.mjs          ← testes unitários do Worker
  d1_migrate_deleted_at.py ← exemplo de migração D1 via API (coluna deleted_at)
  update_asaas_webhook_events.py ← utilitário (descobriu que o Asaas não tem
                             eventos de cliente — ver §8)
  infra.json               ← ids da infra (account, D1, KV) — sem segredos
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
3. **Teste:** `node deploy/smoke_test.js` — tem que dar **71/71 PASS**
   antes de qualquer deploy. Se adicionar comportamento, adicione testes.
4. **Deploy do Worker:** `python3 deploy/deploy_worker.py` (preserva os
   bindings e verifica no final).
5. **Deploy do frontend (só se `app/index.html` mudou):**
   `python3 deploy/upload_app.py`.
6. **Verifique ao vivo:** `GET /api/health` deve devolver `{"ok":true}` e
   a funcionalidade alterada deve ser testada no navegador ou via `curl`
   com o token correto.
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
  escuro; listas com busca, filtros, ordenação e contadores.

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
  (valor global — ver §13); `production_cost`; `tax_rate`.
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
GET  /api/proposals/:id/pdf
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
- **PDF de proposta:** mesmo tema do contrato; conteúdo/seções do template
  aprovado de orçamento (cabeçalho, Contratada/Cliente, tabela de período,
  itens por diária com a conta dos dias, investimento com desconto % sobre
  as diárias e parcelamento 50/50, deslocamento técnico global, formas de
  pagamento, grade bancária, como funciona, condições gerais, aceite com
  cidade/data preenchidos). **Não existe um segundo motor de layout fiel
  ao HTML do template** — o Worker não tem tamanho para isso (ver §12).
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
  `esbuild --minify-whitespace` quando disponível (identificadores
  intactos). **Antes de adicionar código, confira o tamanho** — em
  08/12/2026 o Worker estava em ~110 KiB. Se estourar, a saída é
  remover código ou comprimir mais, nunca "dar um jeito" subindo em
  pedaços pelo CLI.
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

- `node deploy/smoke_test.js` — **71 testes, todos precisam passar**
  antes do deploy. Cobre rotas, PDFs, webhooks (incl. eventos de cliente),
  reconciliação de exclusão/restauração, auth do endpoint admin e sync
  manual. O `ALTER TABLE clients ADD COLUMN deleted_at` do teste é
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
  do **locador** (Hyperview) — diga isso nas propostas e faturas.
- **Bloco de assinatura de contrato:** sempre preencher data e cidade —
  data é a data da assinatura (hoje, quando o contrato é gerado), cidade
  é a cidade do cliente. Nunca deixar "______, ______ de
  ______________________ de __________" em branco.
- **Numeração:** proposta e contrato usam max+1 (nunca COUNT).
- **Layout de proposta:** precisa parecer profissional; fonte Zen Dots
  para o logo Hyperview onde o sistema de geração suportar (o gerador de
  PDF do Worker usa Helvetica e reproduz o tema aprovado estruturalmente).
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
e proposta; assinatura via Autentique (fluxo completo testado com
documento sandbox, contrato migrado para Assinados automaticamente);
webhooks Asaas + Autentique repassando ao CRM em segundos; sync de
clientes por reconciliação a cada 5 min (cron `sync-clientes-asaas`);
sync manual; consulta de CNPJ; acerto entre sócios; faturas/NFS-e com a
regra de 2027.

**Pendente / roadmap:**

- Trocar as senhas iniciais `daniel`/`natan` (ver §14).
- Domínio próprio `crm2.hyperview.com.br` (hoje é workers.dev).
- Link público de proposta (o CRM 2.0 não tem rastreador público; os
  links do CRM antigo não se aplicam).
- Verificação mobile da página de Contratos (~390 px; desktop verificado).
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
