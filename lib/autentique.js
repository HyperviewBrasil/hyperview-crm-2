/* ============================================================================
 * Hyperview CRM 2.0 — lib/autentique.js
 * Cliente GraphQL do Autentique em JS puro (fetch + FormData multipart).
 *
 * Este arquivo é concatenado dentro de worker.js — NÃO use import/export.
 * Expõe as globais:
 *   autentiqueCreateDocument({apiKey, pdfBytes, filename, signers, sandbox,
 *     documentName, message, signaturePage, signatureY})
 *     -> { document_id, link, links, status, sandbox, signers }
 *   autentiqueGetStatus({apiKey, document_id, showSandbox})
 *     -> { status, signers: [{name, email, viewed_at, signed_at}],
 *          finished, document_id, name, sandbox, signed_file_url }
 *
 * A chave da API chega como parâmetro (Worker secret) — NUNCA hardcode.
 * Endpoint: POST https://api.autentique.com.br/v2/graphql (Bearer).
 *
 * Posições validadas em 07/12/2026 (contrato Jovem Pan, teste de assinatura
 * medido no PDF assinado; campo `element`, NÃO `type`):
 *   Hyperview SIGNATURE x 15 y 40 (z = página da assinatura, scale 1.0)
 *   Hyperview SQUARE_INITIALS x 88 y 2 mode ALL scale 1.0 (rubrica, todas as págs.)
 *   Cliente   SIGNATURE x 60 y 40 (z = página da assinatura, scale 1.0)
 *   Cliente   SQUARE_INITIALS x 94 y 2 mode ALL scale 1.0
 * A página da assinatura vem de HV_PDF_LAST_META (pdf.js) quando o PDF foi
 * gerado por generateContractPDF; o padrão é 4 (layout do contrato Jovem Pan).
 * ========================================================================== */

var AUTENTIQUE_ENDPOINT = 'https://api.autentique.com.br/v2/graphql';

/* Posições validadas (x/y em % da página; z = nº da página da assinatura). */
var AUTENTIQUE_POSITIONS = {
  hyperview: [
    { element: 'SIGNATURE', x: 15, y: 40, scale: 1.0 },
    { element: 'SQUARE_INITIALS', x: 88, y: 2, scale: 1.0, mode: 'ALL' }
  ],
  client: [
    { element: 'SIGNATURE', x: 60, y: 40, scale: 1.0 },
    { element: 'SQUARE_INITIALS', x: 94, y: 2, scale: 1.0, mode: 'ALL' }
  ]
};

var AUTENTIQUE_CREATE_MUTATION = 'mutation CreateDocumentMutation(' +
  '$document: DocumentInput!, $signers: [SignerInput!]!, $file: Upload!, $sandbox: Boolean' +
  ') { createDocument(document: $document, signers: $signers, file: $file, sandbox: $sandbox) {' +
  ' id name sandbox created_at' +
  ' signatures { public_id name email action { name } link { short_link } }' +
  ' } }';

var AUTENTIQUE_DOCUMENT_QUERY = 'query GetDocument($id: UUID!) {' +
  ' document(id: $id) {' +
  ' id name sandbox created_at' +
  ' signatures { public_id name email action { name }' +
  '   viewed { created_at } signed { created_at } rejected { created_at }' +
  '   link { short_link } }' +
  ' files { original signed }' +
  ' } }';

var AUTENTIQUE_DOCUMENTS_QUERY = 'query ListDocuments($limit: Int, $page: Int, $showSandbox: Boolean) {' +
  ' documents(limit: $limit, page: $page, showSandbox: $showSandbox) {' +
  ' total data { id name sandbox created_at' +
  ' signatures { public_id name email action { name }' +
  '   viewed { created_at } signed { created_at } rejected { created_at }' +
  '   link { short_link } }' +
  ' files { original signed }' +
  ' } } }';

function hvAuthHeaders(apiKey, extra) {
  var h = { 'Authorization': 'Bearer ' + apiKey, 'User-Agent': 'HyperCRM/2.0 (Hyperview)' };
  if (extra) for (var k in extra) h[k] = extra[k];
  return h;
}

function hvAuthErrorMessage(status, bodyText, bodyJson) {
  if (status === 401) return 'Autentique: chave de API inválida ou revogada (HTTP 401). Verifique o secret da API no Worker.';
  if (status === 403) return 'Autentique: acesso negado (HTTP 403). A chave não tem permissão para esta operação.';
  if (status === 429) return 'Autentique: limite de requisições excedido (HTTP 429, máx. 60/min). Tente novamente em instantes.';
  if (status === 413) return 'Autentique: arquivo excede o tamanho máximo permitido (HTTP 413).';
  if (status >= 500) return 'Autentique: erro interno do servidor (HTTP ' + status + '). Tente novamente.';
  var msg = bodyText || '';
  if (bodyJson && bodyJson.errors && bodyJson.errors.length) {
    msg = bodyJson.errors.map(function (e) { return e.message || JSON.stringify(e); }).join('; ');
  }
  if (msg && msg.length > 500) msg = msg.slice(0, 500) + '…';
  return 'Autentique: erro HTTP ' + status + (msg ? ' — ' + msg : '');
}

function hvGraphQLError(bodyJson) {
  if (bodyJson && bodyJson.errors && bodyJson.errors.length) {
    var msg = bodyJson.errors.map(function (e) { return e.message || JSON.stringify(e); }).join('; ');
    var err = new Error('Autentique: ' + msg);
    err.autentiqueErrors = bodyJson.errors;
    return err;
  }
  return null;
}

async function hvAuthFetchJson(apiKey, body) {
  var res;
  try {
    res = await fetch(AUTENTIQUE_ENDPOINT, {
      method: 'POST',
      headers: hvAuthHeaders(apiKey, { 'Content-Type': 'application/json' }),
      body: JSON.stringify(body)
    });
  } catch (e) {
    throw new Error('Autentique: falha de rede ao chamar a API — ' + (e && e.message ? e.message : e));
  }
  var text = await res.text();
  var json = null;
  try { json = JSON.parse(text); } catch (e) { /* corpo não-JSON */ }
  if (!res.ok) throw new Error(hvAuthErrorMessage(res.status, text, json));
  var gqlErr = hvGraphQLError(json);
  if (gqlErr) throw gqlErr;
  return json;
}

/* Normaliza um documento da API para o shape de status. */
function hvNormalizeDocument(doc) {
  if (!doc) return null;
  var sigs = (doc.signatures || []).filter(function (s) { return s && s.action && s.action.name; });
  var signers = sigs.map(function (s) {
    return {
      public_id: s.public_id || null,
      name: s.name || '',
      email: s.email || '',
      action: s.action ? s.action.name : null,
      viewed_at: s.viewed ? s.viewed.created_at : null,
      signed_at: s.signed ? s.signed.created_at : null,
      rejected_at: s.rejected ? s.rejected.created_at : null,
      link: s.link ? s.link.short_link : null
    };
  });
  var anyRejected = signers.some(function (s) { return !!s.rejected_at; });
  var actionable = signers.filter(function (s) { return s.action === 'SIGN'; });
  var signedCount = actionable.filter(function (s) { return !!s.signed_at; }).length;
  var finished = actionable.length > 0 && signedCount === actionable.length;
  var status = anyRejected ? 'rejected' : (finished ? 'signed' : 'pending');
  return {
    status: status,
    finished: finished,
    document_id: doc.id,
    name: doc.name || null,
    sandbox: !!doc.sandbox,
    created_at: doc.created_at || null,
    signed_file_url: doc.files ? (doc.files.signed || null) : null,
    original_file_url: doc.files ? (doc.files.original || null) : null,
    signers: signers
  };
}

/* --------------------------- criar documento ---------------------------- */

async function autentiqueCreateDocument(opts) {
  opts = opts || {};
  if (!opts.apiKey) throw new Error('Autentique: apiKey é obrigatória (Worker secret).');
  if (!opts.pdfBytes || !opts.pdfBytes.length) throw new Error('Autentique: pdfBytes vazio — gere o PDF antes de enviar.');
  if (!opts.signers || opts.signers.length < 2) {
    throw new Error('Autentique: informe ao menos 2 signers [{name, email}] — o primeiro é a Hyperview, o segundo é o cliente.');
  }
  var filename = opts.filename || 'contrato.pdf';
  var documentName = opts.documentName || filename.replace(/\.pdf$/i, '');
  var sandbox = !!opts.sandbox;

  /* Página da assinatura: parâmetro > meta do pdf.js > padrão 4. */
  var signaturePage = opts.signaturePage;
  if (signaturePage === undefined || signaturePage === null) {
    if (typeof HV_PDF_LAST_META !== 'undefined' && HV_PDF_LAST_META.signaturePage) {
      signaturePage = HV_PDF_LAST_META.signaturePage;
    } else signaturePage = 4;
  }
  var signatureY = (opts.signatureY !== undefined && opts.signatureY !== null)
    ? opts.signatureY
    : ((typeof HV_PDF_LAST_META !== 'undefined' && HV_PDF_LAST_META.signatureY)
      ? HV_PDF_LAST_META.signatureY : 40);

  function positionsFor(kind) {
    return AUTENTIQUE_POSITIONS[kind].map(function (p) {
      var pos = { element: p.element, x: p.x, scale: p.scale };
      /* y da assinatura usa o medido no PDF gerado; rubrica fica em y=2. */
      pos.y = (p.element === 'SIGNATURE') ? signatureY : p.y;
      if (p.element === 'SIGNATURE') pos.z = signaturePage;
      if (p.mode) pos.mode = p.mode;
      return pos;
    });
  }

  var signersInput = opts.signers.map(function (s, i) {
    var signer = {
      name: s.name,
      action: s.action || 'SIGN',
      positions: positionsFor(i === 0 ? 'hyperview' : 'client')
    };
    if (s.email) signer.email = s.email;
    if (s.phone) signer.phone = s.phone;
    return signer;
  });

  var document = { name: documentName };
  if (opts.message) document.message = opts.message;

  var variables = {
    document: document,
    signers: signersInput,
    file: null,
    sandbox: sandbox
  };

  /* Multipart (graphql-multipart-request-spec): operations + map + file. */
  var form = new FormData();
  form.append('operations', JSON.stringify({
    query: AUTENTIQUE_CREATE_MUTATION, variables: variables
  }));
  form.append('map', JSON.stringify({ file: ['variables.file'] }));
  var blob = new Blob([opts.pdfBytes], { type: 'application/pdf' });
  form.append('file', blob, filename);

  var res;
  try {
    res = await fetch(AUTENTIQUE_ENDPOINT, {
      method: 'POST',
      headers: hvAuthHeaders(opts.apiKey),
      body: form
    });
  } catch (e) {
    throw new Error('Autentique: falha de rede ao enviar o documento — ' + (e && e.message ? e.message : e));
  }
  var text = await res.text();
  var json = null;
  try { json = JSON.parse(text); } catch (e) { /* corpo não-JSON */ }
  if (!res.ok) throw new Error(hvAuthErrorMessage(res.status, text, json));
  var gqlErr = hvGraphQLError(json);
  if (gqlErr) throw gqlErr;
  var created = json && json.data ? json.data.createDocument : null;
  if (!created || !created.id) {
    throw new Error('Autentique: resposta inesperada ao criar o documento — ' + text.slice(0, 300));
  }
  var createdSigs = (created.signatures || []).filter(function (s) { return s && s.action && s.action.name; });
  var clientSig = createdSigs[1] || createdSigs[0] || null;
  var hyperviewSig = createdSigs[0] || null;
  return {
    document_id: created.id,
    link: clientSig && clientSig.link ? clientSig.link.short_link : null,
    links: {
      hyperview: hyperviewSig && hyperviewSig.link ? hyperviewSig.link.short_link : null,
      client: clientSig && clientSig.link ? clientSig.link.short_link : null
    },
    status: 'pending',
    sandbox: !!created.sandbox,
    name: created.name || documentName,
    created_at: created.created_at || null,
    signers: createdSigs.map(function (s) {
      return {
        name: s.name || '', email: s.email || '',
        link: s.link ? s.link.short_link : null
      };
    })
  };
}

/* -------------------------- consultar status ---------------------------- */

async function autentiqueGetStatus(opts) {
  opts = opts || {};
  if (!opts.apiKey) throw new Error('Autentique: apiKey é obrigatória (Worker secret).');
  if (!opts.document_id) throw new Error('Autentique: document_id é obrigatório.');

  var json = await hvAuthFetchJson(opts.apiKey, {
    query: AUTENTIQUE_DOCUMENT_QUERY,
    variables: { id: opts.document_id }
  });
  var doc = json && json.data ? json.data.document : null;

  if (!doc) {
    /* Fallback: lista (inclui sandbox) e filtra pelo id. */
    var list = await hvAuthFetchJson(opts.apiKey, {
      query: AUTENTIQUE_DOCUMENTS_QUERY,
      variables: { limit: 60, page: 1, showSandbox: true }
    });
    var data = (list && list.data && list.data.documents && list.data.documents.data) || [];
    for (var i = 0; i < data.length; i++) {
      if (data[i].id === opts.document_id) { doc = data[i]; break; }
    }
  }
  if (!doc) {
    throw new Error('Autentique: documento ' + opts.document_id + ' não encontrado.');
  }
  return hvNormalizeDocument(doc);
}

/* Gera o link de assinatura de um signatário, sem precisar do painel.
   A query de documento devolve link:null para signatários com e-mail —
   o link só vem na criação do documento ou por esta mutação. */
async function autentiqueCreateSignatureLink(opts) {
  opts = opts || {};
  if (!opts.apiKey) throw new Error('Autentique: apiKey é obrigatória (Worker secret).');
  if (!opts.public_id || !/^[0-9a-f]{32}$/i.test(opts.public_id)) throw new Error('Autentique: public_id inválido.');
  var json = await hvAuthFetchJson(opts.apiKey, {
    query: 'mutation { createLinkToSignature(public_id: "' + opts.public_id + '") { short_link } }',
    variables: {}
  });
  var link = json && json.data && json.data.createLinkToSignature ? json.data.createLinkToSignature.short_link : null;
  if (!link) throw new Error('Autentique: não foi possível gerar o link de assinatura.');
  return link;
}
