# Correções de schema + limpeza da migração — HyperCRM 2.0

Data: 08/12/2026 (execução em background, subagente de correções)

## Decisão de contexto

NÃO HÁ MIGRAÇÃO. O sistema começa do zero. Todos os artefatos de migração do
CRM antigo (Supabase) foram cancelados e retirados do caminho do deploy.

## 1. infra.json — OK

Verificado em `deploy/infra.json`, IDs conferem com os da tarefa:

- account_id: `5b78000e3fe10955fc11f191528ad19f`
- D1: `hyperview-crm` — `bae49c55-b45d-4545-a431-44bfbb4b7819`
- KV: `hyperview-crm-assets` — `d35e613566d441119c2fd7ed6d0daa83`

O arquivo existia e estava correto; não precisou ser reescrito.

## 2. Cancelamento da migração — concluído

Movidos para `data/_cancelled/`:

- `raw_clients.json`, `raw_contracts.json`, `raw_financial_records.json`,
  `raw_proposals.json`
- `seed_clients.json`, `seed_contracts.json`, `seed_invoices.json`,
  `seed_proposals.json`
- `mapping_divergences.txt`

Movidos para `deploy/_cancelled/`:

- `seed.py`, `verify_seed.py`

Verificação: `find data deploy -name 'raw_*.json' -o -name 'seed_*.json'`
fora de `_cancelled/` retorna vazio. Nada de dados do Supabase/CRM antigo
permanece no caminho do deploy. Os arquivos foram movidos (não apagados),
para eventual consulta histórica.

## 3. schema.sql — atualizado

Alterações em `deploy/schema.sql`:

- (a) Nova tabela `fiscal_documents` (id, contract_id, type, number,
  access_key, portal_url, competence_date, value, taker_name, taker_cnpj,
  status, issued_at) + índice `idx_fiscal_contract` em `contract_id`.
- (b) Coluna `tax_value REAL` adicionada à tabela `contracts` (imposto
  Simples Nacional, valor editável por contrato).
- (c) Seed de settings: `tax_rate=6` substituído por
  `tax_rate_suggestion=6` — apenas sugestão, nunca aplicada automaticamente.
  Seed de `users=["Daniel", "Natan"]` mantida, sem senhas.

## 4. Delta aplicado no D1 — aplicado e verificado

Aplicado em UMA única chamada ao CLI `cloudflare execute` (aprovação do
usuário concedida), via API D1 `/query`, contra o banco já existente
`hyperview-crm` (`bae49c55-b45d-4545-a431-44bfbb4b7819`):

1. `CREATE TABLE IF NOT EXISTS fiscal_documents (...)` — success
2. `CREATE INDEX IF NOT EXISTS idx_fiscal_contract ...` — success
3. `ALTER TABLE contracts ADD COLUMN tax_value REAL` — success
   (coluna não existia antes; `has_tax_value_before: false`)
4. `INSERT OR REPLACE INTO settings ... ('tax_rate_suggestion', '6')` —
   success, 1 linha alterada
5. `DELETE FROM settings WHERE key = 'tax_rate'` — success, 1 linha removida

Verificação (mesma chamada, leitura direta do D1):

- Tabelas: clients, contracts, expenses, fiscal_documents, invoices,
  payments, proposals, reimbursements, settings, settlements (+ `_cf_KV`
  interna). **fiscal_documents existe.**
- Colunas de `contracts` após o delta: inclui `tax_value` (última coluna).
- Colunas de `fiscal_documents`: id, contract_id, type, number, access_key,
  portal_url, competence_date, value, taker_name, taker_cnpj, status,
  issued_at (12/12).
- Settings atuais: `tax_rate_suggestion = 6` e
  `users = ["Daniel", "Natan"]`. **`tax_rate` não existe mais.**

## Bloqueios

Nenhum. A única aprovação de CLI necessária foi concedida durante a execução.

## Não feito (fora do escopo desta tarefa)

- Deploy do Worker e upload do frontend não executados, conforme instruído.
- Nenhuma leitura ou escrita no CRM atual nem no Supabase.
