-- HyperCRM 2.0 — schema D1 (SQLite)
-- Tipos: TEXT para ids/datas (ISO), REAL para valores, JSON como TEXT.

CREATE TABLE IF NOT EXISTS clients (
  id TEXT PRIMARY KEY,
  cnpj TEXT UNIQUE,
  razao_social TEXT,
  nome_fantasia TEXT,
  contact_name TEXT,
  whatsapp TEXT,
  email TEXT,
  address TEXT,
  asaas_customer_id TEXT,
  asaas_sync_status TEXT DEFAULT 'not_synced',
  asaas_sync_error TEXT,
  deleted_at TEXT,
  created_at TEXT
);

CREATE TABLE IF NOT EXISTS proposals (
  id TEXT PRIMARY KEY,
  code TEXT UNIQUE,
  client_id TEXT,
  items TEXT,
  travel_costs REAL,
  production_costs REAL,
  discount REAL,
  total_value REAL,
  status TEXT,
  start_date TEXT,
  end_date TEXT,
  event_location TEXT,
  event_description TEXT,
  valid_until TEXT,
  public_token TEXT,
  created_at TEXT
);

CREATE TABLE IF NOT EXISTS contracts (
  id TEXT PRIMARY KEY,
  code TEXT UNIQUE,
  proposal_id TEXT,
  client_id TEXT,
  signatory_name TEXT,
  signatory_cpf TEXT,
  signatory_rg TEXT,
  signatory_address TEXT,
  signatory_emails TEXT,
  installation_address TEXT,
  installation_contact_name TEXT,
  installation_contact_whatsapp TEXT,
  billing_contact_name TEXT,
  billing_contact_email TEXT,
  items TEXT,
  travel_costs REAL,
  production_costs REAL,
  discount REAL,
  contract_value REAL,
  tax_value REAL,
  status TEXT,
  autentique_document_id TEXT,
  signed_at TEXT,
  signature_state TEXT,
  created_at TEXT
);

CREATE TABLE IF NOT EXISTS invoices (
  id TEXT PRIMARY KEY,
  contract_id TEXT,
  installments TEXT,
  billing_status TEXT,
  revenue REAL,
  expenses REAL,
  profit REAL
);

CREATE TABLE IF NOT EXISTS payments (
  id TEXT PRIMARY KEY,
  asaas_payment_id TEXT UNIQUE,
  client_id TEXT,
  contract_id TEXT,
  value REAL,
  due_date TEXT,
  status TEXT,
  billing_type TEXT,
  description TEXT
);

CREATE TABLE IF NOT EXISTS expenses (
  id TEXT PRIMARY KEY,
  contract_id TEXT,
  type TEXT,
  description TEXT,
  value REAL,
  date TEXT
);

CREATE TABLE IF NOT EXISTS settlements (
  id TEXT PRIMARY KEY,
  period_label TEXT,
  contract_ids TEXT,
  gross REAL,
  taxes REAL,
  costs REAL,
  reimbursements REAL,
  net REAL,
  daniel_share REAL,
  natan_share REAL,
  status TEXT,
  closed_at TEXT
);

CREATE TABLE IF NOT EXISTS reimbursements (
  id TEXT PRIMARY KEY,
  settlement_id TEXT,
  paid_by TEXT,
  description TEXT,
  value REAL,
  date TEXT
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT
);

CREATE TABLE IF NOT EXISTS fiscal_documents (
  id TEXT PRIMARY KEY,
  contract_id TEXT,
  type TEXT,
  number TEXT,
  access_key TEXT,
  portal_url TEXT,
  competence_date TEXT,
  value REAL,
  taker_name TEXT,
  taker_cnpj TEXT,
  status TEXT,
  issued_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_fiscal_contract ON fiscal_documents(contract_id);

-- Índices úteis
CREATE INDEX IF NOT EXISTS idx_proposals_client_id ON proposals(client_id);
CREATE INDEX IF NOT EXISTS idx_proposals_status ON proposals(status);
CREATE UNIQUE INDEX IF NOT EXISTS idx_proposals_public_token ON proposals(public_token);
CREATE INDEX IF NOT EXISTS idx_contracts_proposal_id ON contracts(proposal_id);
CREATE INDEX IF NOT EXISTS idx_contracts_status ON contracts(status);
CREATE INDEX IF NOT EXISTS idx_payments_asaas_payment_id ON payments(asaas_payment_id);
CREATE INDEX IF NOT EXISTS idx_payments_status ON payments(status);

-- Seed de settings (tax_rate_suggestion é apenas sugestão de 6%, nunca aplicada automaticamente; imposto Simples Nacional é editável por contrato em contracts.tax_value; senhas de usuários serão definidas pelo coordenador depois)
INSERT OR IGNORE INTO settings (key, value) VALUES ('tax_rate_suggestion', '6');
INSERT OR IGNORE INTO settings (key, value) VALUES ('users', '["Daniel", "Natan"]');
