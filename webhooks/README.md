# Webhooks — receptores Asaas e Autentique

Dois Workers que recebem os webhooks e os repassam ao HyperCRM 2.0 em
tempo real, para o CRM atualizar o D1 em segundos (sem esperar o
"Atualizar status" ou o sync manual).

- `autentique-webhook` — https://autentique-webhook.hyperviewbrasil.workers.dev/
  Valida HMAC-SHA256 (`x-autentique-signature`, segredo em KV `hmac_secret`),
  guarda os últimos 100 eventos em KV (`EVENTS`/`events`) e repassa cada
  evento ao CRM (`POST /api/webhooks/autentique`, com `document_id`).
  O CRM confere o documento na API da Autentique e grava
  `contracts.signature_state` (visto/assinado/rejeitado por signatário) e,
  quando finalizado, `signed_at` + status Assinado.
- `asaas-webhook` — https://asaas-webhook.hyperviewbrasil.workers.dev/
  Valida o token (`asaas-access-token`, em KV `auth_token`), guarda os
  últimos 100 eventos em KV e repassa cada pagamento ao CRM
  (`POST /api/webhooks/asaas`). O CRM insere/atualiza a cobrança em
  `payments` com a mesma regra do sync manual.

## Segredo compartilhado

`deploy/webhook_secret.txt` (modo 600, gerado no primeiro deploy, nunca
impresso) é a variável `WEBHOOK_SECRET` nos três Workers. Os endpoints
`/api/webhooks/*` do CRM só aceitam chamadas com o header
`x-webhook-secret` igual a ele. O deploy do CRM preserva variáveis não
gerenciadas, então o segredo sobrevive aos redeploys.

## Deploy

```
python3 deploy/deploy_webhooks.py
```

O script lê as settings atuais de cada Worker e as preserva no PUT/PATCH
— o PUT de script substitui todos os bindings, e mandar só o KV apagaria
o segredo (mesmo incidente do CRM em 08/12/2026).

## Monitoramento

O cron `monitor-webhooks` (a cada 30 min) continua conferindo os dois
receptores e avisando no chat principal sobre eventos novos ou falhas.
Ele é o alerta; o repasso aqui é a atualização em tempo real do CRM.
