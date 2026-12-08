/* ============================================================================
 * Hyperview CRM 2.0 — lib/pdf.js
 * Escritor de PDF mínimo em JS puro (sem dependências externas).
 *
 * Este arquivo é concatenado dentro de worker.js — NÃO use import/export.
 * Expõe as globais:
 *   generateContractPDF(contract, proposal, client, settings) -> Uint8Array
 *   contractPreviewHtml(contract, proposal, client, settings) -> string
 *   HV_PDF_LAST_META -> { pages, signaturePage, signatureY } da última
 *     geração (a página da assinatura é usada pelo Autentique como `z`).
 *
 * Layout A4, fontes padrão Helvetica / Helvetica-Bold (WinAnsiEncoding).
 * Acentos: conversão UTF-16 -> WinAnsi com fallback seguro ('?').
 * ========================================================================== */

var HV_PDF_PAGE_W = 595.28;          /* A4 em pontos */
var HV_PDF_PAGE_H = 841.89;
/* Margens ABNT (NBR 14724): esquerda e superior 3 cm, direita e inferior 2 cm. */
var HV_PDF_MARGIN_L = 85.04;         /* 3 cm — margem esquerda */
var HV_PDF_MARGIN_R = 56.69;         /* 2 cm — margem direita */
var HV_PDF_MARGIN = HV_PDF_MARGIN_L; /* compat: margem esquerda */
var HV_PDF_TOP = 85.04;              /* 3 cm — margem superior */
var HV_PDF_BOTTOM = 56.69;           /* 2 cm — margem inferior */
var HV_PDF_CONTENT_W = HV_PDF_PAGE_W - HV_PDF_MARGIN_L - HV_PDF_MARGIN_R;
var HV_INDENT = 35.43;               /* ABNT: recuo de 1ª linha 1,25 cm */
var HV_LINE = 1.5;                   /* ABNT: espaçamento entrelinhas 1,5 */

/* Larguras AFM (unidades de 1000) dos glifos ASCII 32..126. */
var HV_W_REG = [278,278,355,556,556,889,667,222,333,333,389,584,278,333,278,278,
  556,556,556,556,556,556,556,556,556,556,278,278,584,584,584,556,1015,
  667,667,722,722,667,611,778,722,278,500,667,556,833,722,778,667,778,722,
  667,611,722,667,944,667,667,611,278,278,278,469,556,222,556,556,500,556,
  556,278,556,556,222,222,500,222,833,556,556,556,556,333,500,278,556,500,
  722,500,500,500,334,260,334,584];
var HV_W_BOLD = [278,333,474,556,556,889,722,238,333,333,389,584,278,333,278,278,
  556,556,556,556,556,556,556,556,556,556,333,333,584,584,584,611,975,
  722,722,722,722,667,611,778,722,278,556,722,611,833,722,778,667,778,722,
  667,611,722,667,944,667,667,611,333,278,333,584,556,238,556,611,556,611,
  556,333,611,611,278,278,556,278,889,611,611,611,611,389,556,333,611,556,
  722,556,556,500,334,280,334,584];

/* Base sem acento -> largura da letra base (para caracteres Latin-1). */
var HV_ACCENT_BASE = {
  'à': 'a', 'á': 'a', 'â': 'a', 'ã': 'a', 'ä': 'a', 'å': 'a', 'æ': 'a',
  'ç': 'c', 'è': 'e', 'é': 'e', 'ê': 'e', 'ë': 'e',
  'ì': 'i', 'í': 'i', 'î': 'i', 'ï': 'i',
  'ñ': 'n', 'ò': 'o', 'ó': 'o', 'ô': 'o', 'õ': 'o', 'ö': 'o',
  'ù': 'u', 'ú': 'u', 'û': 'u', 'ü': 'u', 'ý': 'y', 'ÿ': 'y',
  'À': 'A', 'Á': 'A', 'Â': 'A', 'Ã': 'A', 'Ä': 'A', 'Å': 'A', 'Æ': 'A',
  'Ç': 'C', 'È': 'E', 'É': 'E', 'Ê': 'E', 'Ë': 'E',
  'Ì': 'I', 'Í': 'I', 'Î': 'I', 'Ï': 'I',
  'Ñ': 'N', 'Ò': 'O', 'Ó': 'O', 'Ô': 'O', 'Õ': 'O', 'Ö': 'O',
  'Ù': 'U', 'Ú': 'U', 'Û': 'U', 'Ü': 'U', 'Ý': 'Y'
};
var HV_EXTRA_WIDTH = { /* caracteres fora do Latin-1 com largura conhecida */
  '€': 556, '–': 556, '—': 1000, '‘': 222, '’': 222, '“': 333, '”': 333,
  '•': 556, '…': 1000, '™': 1000, '°': 333, 'ª': 276, 'º': 276, '×': 584
};

/* Unicode (faixa de pontuação) -> byte WinAnsi. */
var HV_WINANSI_PUNCT = {
  '€': 0x80, '‚': 0x82, 'ƒ': 0x83, '„': 0x84, '…': 0x85, '†': 0x86,
  '‡': 0x87, 'ˆ': 0x88, '‰': 0x89, 'Š': 0x8A, '‹': 0x8B, 'Œ': 0x8C,
  'Ž': 0x8E, '‘': 0x91, '’': 0x92, '“': 0x93, '”': 0x94, '•': 0x95,
  '–': 0x96, '—': 0x97, '˜': 0x98, '™': 0x99, 'š': 0x9A, '›': 0x9B,
  'œ': 0x9C, 'ž': 0x9E, 'Ÿ': 0x9F
};

function hvCharWidth(ch, bold) {
  var code = ch.charCodeAt(0);
  var table = bold ? HV_W_BOLD : HV_W_REG;
  if (code >= 32 && code <= 126) return table[code - 32];
  if (code >= 160 && code <= 255) {
    var base = HV_ACCENT_BASE[ch];
    if (base) return hvCharWidth(base, bold);
    if (code === 160) return 278; /* nbsp = espaço */
    return 556;
  }
  if (HV_EXTRA_WIDTH[ch] !== undefined) return HV_EXTRA_WIDTH[ch];
  return 556;
}

function hvTextWidth(str, bold, size) {
  var w = 0;
  for (var i = 0; i < str.length; i++) w += hvCharWidth(str.charAt(i), bold);
  return (w * size) / 1000;
}

/* Converte string JS -> bytes WinAnsi (fallback '?' p/ o que não couber). */
function hvWinAnsiBytes(str) {
  var out = new Uint8Array(str.length);
  for (var i = 0; i < str.length; i++) {
    var code = str.charCodeAt(i);
    var b;
    if (code < 128) b = code;
    else if (code >= 160 && code <= 255) b = code;
    else if (HV_WINANSI_PUNCT[str.charAt(i)] !== undefined) b = HV_WINANSI_PUNCT[str.charAt(i)];
    else b = 63; /* '?' */
    out[i] = b;
  }
  return out;
}

/* Escapa bytes p/ string literal PDF: () \ e bytes >= 127 em octal. */
function hvPdfLiteral(bytes) {
  var s = '';
  for (var i = 0; i < bytes.length; i++) {
    var b = bytes[i];
    if (b === 40) s += '\\(';
    else if (b === 41) s += '\\)';
    else if (b === 92) s += '\\\\';
    else if (b < 32 || b > 126) {
      s += '\\' + ('00' + b.toString(8)).slice(-3);
    } else s += String.fromCharCode(b);
  }
  return '(' + s + ')';
}

function hvPdfTextOp(str, x, yTop, font, size) {
  var y = HV_PDF_PAGE_H - yTop;
  return 'BT /' + font + ' ' + size + ' Tf 1 0 0 1 ' + x.toFixed(2) + ' ' +
    y.toFixed(2) + ' Tm ' + hvPdfLiteral(hvWinAnsiBytes(str)) + ' Tj ET\n';
}

/* Quebra de linha por largura máxima (usa larguras reais da fonte). */
function hvWrap(str, bold, size, maxW) {
  var words = String(str).split(/\s+/).filter(function (w) { return w.length > 0; });
  var lines = [];
  var cur = '';
  for (var i = 0; i < words.length; i++) {
    var trial = cur ? cur + ' ' + words[i] : words[i];
    if (hvTextWidth(trial, bold, size) <= maxW || !cur) cur = trial;
    else { lines.push(cur); cur = words[i]; }
  }
  if (cur) lines.push(cur);
  return lines.length ? lines : [''];
}

/* ------------------------- utilidades de dados -------------------------- */

function hvPick(obj) {
  for (var i = 1; i < arguments.length; i++) {
    if (obj && obj[arguments[i]] !== undefined && obj[arguments[i]] !== null &&
        obj[arguments[i]] !== '') return obj[arguments[i]];
  }
  return undefined;
}
function hvNum(v, def) {
  var n = typeof v === 'string' ? parseFloat(v.replace(/\./g, '').replace(',', '.')) : Number(v);
  return isFinite(n) ? n : (def || 0);
}
function hvDash(v) {
  return (v === undefined || v === null || v === '') ? '—' : String(v);
}
function hvParseDate(v) {
  if (!v) return null;
  if (v instanceof Date) return isNaN(v.getTime()) ? null : v;
  var m = String(v).match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  var d = new Date(v);
  return isNaN(d.getTime()) ? null : d;
}
var HV_MONTHS_PT = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho',
  'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
function hvFmtDate(d) {
  if (!d) return '—';
  var dd = String(d.getUTCDate()).padStart(2, '0');
  var mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  return dd + '/' + mm + '/' + d.getUTCFullYear();
}
function hvFmtDateLong(d) {
  if (!d) return '—';
  return d.getUTCDate() + ' de ' + HV_MONTHS_PT[d.getUTCMonth()] + ' de ' + d.getUTCFullYear();
}
/* Data de hoje no fuso de São Paulo (assinatura do contrato). */
function hvTodaySaoPaulo() {
  try {
    var parts = new Intl.DateTimeFormat('pt-BR', {
      timeZone: 'America/Sao_Paulo', day: 'numeric', month: 'numeric', year: 'numeric'
    }).formatToParts(new Date());
    var p = {};
    parts.forEach(function (x) { p[x.type] = x.value; });
    return new Date(Date.UTC(+p.year, +p.month - 1, +p.day));
  } catch (e) {
    var now = new Date();
    return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  }
}
function hvAddDays(d, n) {
  if (!d) return null;
  return new Date(d.getTime() + n * 86400000);
}
function hvFmtBRL(n) {
  var v = hvNum(n, 0);
  try {
    return v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  } catch (e) {
    var neg = v < 0;
    var abs = Math.abs(v).toFixed(2).split('.');
    var int = abs[0].replace(/\B(?=(\d{3})+(?!\d))/g, '.');
    return (neg ? '-R$ ' : 'R$ ') + int + ',' + abs[1];
  }
}
function hvEscapeHtml(s) {
  return String(s === undefined || s === null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .split('"').join('&quot;');
}

/* ----------------- modelo normalizado (PDF e HTML compartilham) --------- */

var HV_DEFAULT_COMPANY = {
  name: 'Hyperview Marketing e Eventos',
  cnpj: '49.904.720/0001-70',
  address: 'Rua Padre Carmine Fasulo, 275 — Apt. 203, Nossa Senhora de Lourdes, Caxias do Sul/RS, CEP 95070-200',
  email: 'contato@hyperview.com.br',
  phone: '(21) 98729-6134',
  site: 'www.hyperview.com.br'
};
var HV_DEFAULT_BANK = {
  bank: 'Banco 461 – Asaas I.P S.A',
  agency: '0001',
  account: '6637857-1',
  accountType: 'Conta de Pagamento',
  holder: 'HYPERVIEW MARKETING E EVENTOS'
};

function hvBuildModel(contract, proposal, client, settings) {
  contract = contract || {};
  proposal = proposal || {};
  client = client || {};
  settings = settings || {};
  var company = Object.assign({}, HV_DEFAULT_COMPANY, settings.company || {});
  var bank = Object.assign({}, HV_DEFAULT_BANK, settings.bank || {});

  var startDate = hvParseDate(hvPick(proposal, 'start_date', 'startDate', 'event_start') ||
    hvPick(contract, 'start_date', 'startDate'));
  var endDate = hvParseDate(hvPick(proposal, 'end_date', 'endDate', 'event_end') ||
    hvPick(contract, 'end_date', 'endDate'));
  var setupDate = hvParseDate(hvPick(contract, 'setup_date', 'setupDate', 'montagem_date') ||
    hvPick(proposal, 'setup_date', 'setupDate'));
  /* 2ª parcela: dia anterior à montagem (montagem = setup_date, ou o 1º dia do evento). */
  var montageDate = setupDate || startDate;
  var secondDue = montageDate ? hvAddDays(montageDate, -1) : null;

  var rawItems = hvPick(proposal, 'items') || hvPick(contract, 'items') || [];
  var items = rawItems.map(function (it) {
    var qty = hvNum(hvPick(it, 'quantity', 'qty', 'days', 'diarias', 'diárias'), 1);
    var daily = hvNum(hvPick(it, 'daily_rate', 'dailyRate', 'unit_price', 'unitPrice', 'price', 'rate'), 0);
    var total = hvPick(it, 'total') !== undefined ? hvNum(it.total, 0) : qty * daily;
    return {
      name: hvPick(it, 'product', 'name', 'description', 'item') || '—',
      qty: qty, daily: daily, total: total
    };
  });
  var dailySubtotal = items.reduce(function (a, it) { return a + it.total; }, 0);
  var displacement = hvNum(hvPick(proposal, 'displacement', 'technical_displacement',
    'deslocamento_tecnico', 'deslocamento') || hvPick(contract, 'displacement'), 0);
  var production = hvNum(hvPick(proposal, 'production', 'producao') ||
    hvPick(contract, 'production'), 0);
  var discount = hvNum(hvPick(proposal, 'discount', 'desconto') ||
    hvPick(contract, 'discount'), 0);
  var total = hvPick(contract, 'contract_value', 'contractValue');
  if (total === undefined) total = hvPick(proposal, 'total_value', 'totalValue', 'total');
  if (total === undefined) total = hvPick(contract, 'total');
  if (total === undefined) total = dailySubtotal + displacement + production - discount;
  total = hvNum(total, 0);
  var p1 = Math.round((total / 2) * 100) / 100;
  var p2 = Math.round((total - p1) * 100) / 100;

  var clientAddr = hvPick(client, 'address', 'endereco') || '';
  if (!clientAddr) {
    var parts = [hvPick(client, 'street', 'logradouro'), hvPick(client, 'number', 'numero'),
      hvPick(client, 'complement', 'complemento'), hvPick(client, 'neighborhood', 'bairro'),
      hvPick(client, 'zip', 'cep')].filter(Boolean);
    clientAddr = parts.join(', ');
  }
  var clientCity = hvPick(client, 'city', 'cidade') || '';
  var clientState = hvPick(client, 'state', 'uf', 'estado') || '';
  var clientDoc = hvPick(client, 'cnpj', 'cpf', 'document', 'documento') || '';

  return {
    company: company,
    bank: bank,
    code: hvPick(contract, 'code', 'number', 'contract_code', 'id') || '—',
    eventName: hvPick(proposal, 'event_name', 'eventName') ||
      hvPick(contract, 'event_name', 'eventName') || '—',
    venue: hvPick(proposal, 'venue', 'local', 'event_venue') ||
      hvPick(contract, 'venue', 'local') || '—',
    eventCity: hvPick(proposal, 'city', 'event_city') ||
      hvPick(contract, 'city', 'event_city') || clientCity || '—',
    startDate: startDate, endDate: endDate, setupDate: setupDate,
    secondDue: secondDue, today: hvTodaySaoPaulo(),
    client: {
      name: hvPick(client, 'name', 'company_name', 'razao_social', 'trade_name') || '—',
      doc: clientDoc, docLabel: (client.cnpj || client.document || '').toString().length > 11 ? 'CNPJ' : (clientDoc ? 'CPF/CNPJ' : ''),
      address: clientAddr || '—',
      city: clientCity, state: clientState,
      email: hvPick(client, 'email') || '—',
      phone: hvPick(client, 'phone', 'telefone') || '—',
      signerName: hvPick(contract, 'signatory_name', 'signatoryName') ||
        hvPick(client, 'signer_name', 'signerName', 'contact_name', 'contactName') ||
        hvPick(client, 'name', 'company_name', 'razao_social') || '—',
      /* E-mail do signatário do CONTRATO (primeiro, se vários) — é ele que
         recebe o documento no Autentique; cai para o e-mail do cliente. */
      signerEmail: (function () {
        var se = hvPick(contract, 'signatory_emails', 'signatoryEmails') || '';
        var first = String(se).split(/[;,]/)[0].trim();
        return first || hvPick(client, 'signer_email', 'signerEmail') || hvPick(client, 'email') || '';
      })()
    },
    items: items,
    dailySubtotal: dailySubtotal,
    displacement: displacement,
    production: production,
    discount: discount,
    total: total,
    parcel1: p1, parcel2: p2
  };
}

/* ------------------------- construtor de PDF ---------------------------- */

/* Cores do tema Hyperview (mesmo tema da proposta e do contrato modelo). */
var HV_NAVY = [0.09, 0.14, 0.25];   /* #17233f */
var HV_CYAN = [0.05, 0.57, 0.70];   /* #0891b2 */
var HV_CYAN_DK = [0.05, 0.45, 0.57]; /* #0e7490 — texto ciano sobre branco */
var HV_LT = [0.95, 0.96, 0.98];     /* fundo claro de caixas */
var HV_LTBLUE = [0.88, 0.96, 0.99]; /* fundo azul claro */
var HV_GRAY = [0.36, 0.42, 0.51];   /* texto secundário */

function hvNewPdfDoc() {
  return {
    pages: [],          /* [{ ops: [string] }] */
    page: null,
    y: HV_PDF_TOP,
    meta: { pages: 0, signaturePage: 0, signatureY: 40 },

    newPage: function () {
      this.page = { ops: [] };
      this.pages.push(this.page);
      this.y = HV_PDF_TOP;
      this.meta.pages = this.pages.length;
    },
    ensureSpace: function (h) {
      if (this.y + h > HV_PDF_PAGE_H - HV_PDF_BOTTOM) this.newPage();
    },
    op: function (s) { this.page.ops.push(s); },
    text: function (str, x, yTop, bold, size) {
      this.op(hvPdfTextOp(str, x, yTop, bold ? 'F2' : 'F1', size));
    },
    /* Linha de texto com segmentos [ {t, bold} ]; retorna largura total. */
    richLine: function (parts, x, yTop, size) {
      var cx = x;
      for (var i = 0; i < parts.length; i++) {
        if (parts[i].t) {
          this.text(parts[i].t, cx, yTop, !!parts[i].bold, size);
          cx += hvTextWidth(parts[i].t, !!parts[i].bold, size);
        }
      }
      return cx - x;
    },
    /* Parágrafo ABNT: entrelinhas 1,5; recuo de 1ª linha (opts.indent);
     * texto justificado (opts.justify) exceto na última linha. */
    para: function (str, size, bold, opts) {
      opts = opts || {};
      var lh = size * HV_LINE;
      var x = opts.x !== undefined ? opts.x : HV_PDF_MARGIN;
      var maxW = (opts.maxW !== undefined ? opts.maxW : HV_PDF_CONTENT_W);
      var indent = opts.indent || 0;
      var justify = !!opts.justify;
      var words = String(str).split(/\s+/).filter(function (w) { return w.length > 0; });
      var lines = [];
      var cur = '', curW = indent;
      var sp = hvTextWidth(' ', bold, size);
      for (var i = 0; i < words.length; i++) {
        var ww = hvTextWidth(words[i], bold, size);
        var trial = cur ? curW + sp + ww : curW + ww;
        if (trial <= maxW || !cur) { cur = cur ? cur + ' ' + words[i] : words[i]; curW = trial; }
        else { lines.push(cur); cur = words[i]; curW = ww; }
      }
      if (cur) lines.push(cur);
      if (!lines.length) lines = [''];
      this.ensureSpace(lines.length * lh);
      for (var j = 0; j < lines.length; j++) {
        var lx = x + (j === 0 ? indent : 0);
        var lw = maxW - (j === 0 ? indent : 0);
        if (justify && j < lines.length - 1) this.justLine(lines[j], lx, this.y, bold, size, lw);
        else this.text(lines[j], lx, this.y, bold, size);
        this.y += lh;
      }
      if (opts.gapAfter) this.y += opts.gapAfter;
    },
    /* Uma linha justificada: distribui o espaço que falta entre as palavras.
     * Linhas curtas demais (<80% da largura) ficam alinhadas à esquerda. */
    justLine: function (str, x, yTop, bold, size, maxW) {
      var words = str.split(' ');
      var tw = hvTextWidth(str, bold, size);
      if (words.length < 2 || tw < maxW * 0.8) {
        this.text(str, x, yTop, bold, size);
        return;
      }
      var sp = hvTextWidth(' ', bold, size);
      var extra = (maxW - tw) / (words.length - 1);
      var cx = x;
      for (var i = 0; i < words.length; i++) {
        this.text(words[i], cx, yTop, bold, size);
        cx += hvTextWidth(words[i], bold, size) + sp + extra;
      }
    },
    gap: function (h) { this.y += h; },
    hline: function (x1, x2, yTop, width) {
      var y = HV_PDF_PAGE_H - yTop;
      this.op(x1.toFixed(2) + ' ' + y.toFixed(2) + ' m ' + x2.toFixed(2) + ' ' +
        y.toFixed(2) + ' l ' + (width || 0.5) + ' w S\n');
    },
    rect: function (x, yTop, w, h, fill, stroke) {
      var y = HV_PDF_PAGE_H - (yTop + h);
      var op = x.toFixed(2) + ' ' + y.toFixed(2) + ' ' + w.toFixed(2) + ' ' + h.toFixed(2) + ' re ';
      if (fill && stroke) op += 'B\n';
      else if (fill) op += 'f\n';
      else op += 'S\n';
      this.op(op);
    },
    setFill: function (r, g, b) { this.op(r + ' ' + g + ' ' + b + ' rg\n'); },
    setStroke: function (r, g, b) { this.op(r + ' ' + g + ' ' + b + ' RG\n'); },
    setGray: function (g) { this.op(g + ' g\n'); },

    heading: function (text, size) {
      /* Título de cláusula: azul-marinho em negrito + régua fina abaixo. */
      size = size || 11.5;
      this.ensureSpace(size * 2.2);
      this.gap(8);
      this.setFill(HV_NAVY[0], HV_NAVY[1], HV_NAVY[2]);
      this.text(text, HV_PDF_MARGIN, this.y, true, size);
      this.setFill(0, 0, 0);
      this.y += size * 1.25;
      this.setStroke(HV_NAVY[0], HV_NAVY[1], HV_NAVY[2]);
      this.hline(HV_PDF_MARGIN, HV_PDF_MARGIN + HV_PDF_CONTENT_W, this.y, 0.7);
      this.setStroke(0, 0, 0);
      this.y += 9;
    },
    subheading: function (text) {
      this.ensureSpace(22);
      this.setFill(HV_NAVY[0], HV_NAVY[1], HV_NAVY[2]);
      this.text(text, HV_PDF_MARGIN, this.y, true, 10.5);
      this.setFill(0, 0, 0);
      this.y += 17;
    },
    /* Texto centralizado na largura do conteúdo. */
    centered: function (str, bold, size, color) {
      var tw = hvTextWidth(str, bold, size);
      var x = HV_PDF_MARGIN + (HV_PDF_CONTENT_W - tw) / 2;
      if (color) this.setFill(color[0], color[1], color[2]);
      this.text(str, x, this.y, bold, size);
      if (color) this.setFill(0, 0, 0);
      this.y += size * HV_LINE;
    },
    /* Tabela simples: headers[], rows[][], colWidths[] (soma = conteúdo). */
    table: function (headers, rows, colWidths) {
      var rowH = 17, headH = 19;
      var totalH = headH + rows.length * rowH + 2;
      this.ensureSpace(totalH + 8);
      var x0 = HV_PDF_MARGIN;
      var x1 = x0 + HV_PDF_CONTENT_W;
      var yTop = this.y;
      /* cabeçalho */
      this.setFill(0.09, 0.16, 0.29); /* azul-marinho Hyperview */
      this.rect(x0, yTop, HV_PDF_CONTENT_W, headH, true, false);
      this.setFill(1, 1, 1);
      var cx = x0;
      for (var c = 0; c < headers.length; c++) {
        this.text(headers[c], cx + 6, yTop + 13.5, true, 9.5);
        cx += colWidths[c];
      }
      this.setFill(0, 0, 0);
      var y = yTop + headH;
      for (var r = 0; r < rows.length; r++) {
        if (r % 2 === 1) {
          this.setFill(0.95, 0.96, 0.98);
          this.rect(x0, y, HV_PDF_CONTENT_W, rowH, true, false);
          this.setFill(0, 0, 0);
        }
        cx = x0;
        for (var cc = 0; cc < rows[r].length; cc++) {
          var cell = rows[r][cc];
          var bold = (cc === rows[r].length - 1);
          var tw = hvTextWidth(cell, bold, 9.5);
          var tx = (cc === 0) ? cx + 6 : cx + colWidths[cc] - 6 - tw;
          this.text(cell, tx, y + 12.5, bold, 9.5);
          cx += colWidths[cc];
        }
        y += rowH;
      }
      /* grade */
      this.setStroke(0.75, 0.78, 0.82);
      this.op('0.5 w\n');
      this.rect(x0, yTop, HV_PDF_CONTENT_W, headH + rows.length * rowH, false, true);
      cx = x0;
      for (var k = 0; k < colWidths.length - 1; k++) {
        cx += colWidths[k];
        this.hline(cx, cx, yTop, 0.5);
        var yy = HV_PDF_PAGE_H - yTop;
        this.op(cx.toFixed(2) + ' ' + yy.toFixed(2) + ' m ' + cx.toFixed(2) + ' ' +
          (yy - (headH + rows.length * rowH)).toFixed(2) + ' l S\n');
      }
      this.setStroke(0, 0, 0);
      this.y = y + 10;
    },
    /* Linha "rótulo ......... valor" alinhada à direita. */
    valueRow: function (label, value, bold) {
      var size = 10.5;
      this.ensureSpace(size * 1.6);
      this.text(label, HV_PDF_MARGIN, this.y, !!bold, size);
      var tw = hvTextWidth(value, !!bold, size);
      this.text(value, HV_PDF_MARGIN + HV_PDF_CONTENT_W - tw, this.y, !!bold, size);
      this.y += size * 1.55;
    }
  };
}

/* Faixa de cabeçalho azul-marinho (tema Hyperview): logo à esquerda,
 * dados da empresa à direita, régua ciano abaixo. Usada na 1ª página
 * do contrato e no Anexo I. Deixa doc.y logo abaixo da faixa. */
function hvHeaderBand(doc, m) {
  var bandTop = 24, bandH = 64;
  doc.setFill(HV_NAVY[0], HV_NAVY[1], HV_NAVY[2]);
  doc.rect(0, bandTop, HV_PDF_PAGE_W, bandH, true, false);
  doc.setFill(1, 1, 1);
  doc.text('HYPERVIEW', HV_PDF_MARGIN, bandTop + 28, true, 22);
  doc.text('HOLOGRAMAS PARA EVENTOS', HV_PDF_MARGIN, bandTop + 46, false, 7.5);
  var r1 = m.company.name, r2 = 'CNPJ ' + m.company.cnpj + '  ·  Tel. ' + m.company.phone,
      r3 = 'E-mail ' + m.company.email + '  ·  ' + m.company.site;
  var xR = HV_PDF_PAGE_W - HV_PDF_MARGIN_R;
  doc.text(r1, xR - hvTextWidth(r1, true, 8.5), bandTop + 22, true, 8.5);
  doc.text(r2, xR - hvTextWidth(r2, false, 8), bandTop + 37, false, 8);
  doc.text(r3, xR - hvTextWidth(r3, false, 8), bandTop + 52, false, 8);
  doc.setFill(0, 0, 0);
  doc.setFill(HV_CYAN[0], HV_CYAN[1], HV_CYAN[2]);
  doc.rect(0, bandTop + bandH, HV_PDF_PAGE_W, 2.5, true, false);
  doc.setFill(0, 0, 0);
  doc.y = bandTop + bandH + 16;
}

/* Caixa de parte (LOCADORA/LOCATÁRIA): fundo claro + barra ciano à
 * esquerda + rótulo em ciano + linha em negrito + texto corrido. */
function hvInfoBox(doc, label, boldLine, body) {
  var pad = 10, barW = 3, x0 = HV_PDF_MARGIN;
  var innerW = HV_PDF_CONTENT_W - pad * 2 - barW - 4;
  var bodyLines = hvWrap(body, false, 10, innerW);
  var h = pad + 12 + 13 + bodyLines.length * 14.5 + pad;
  doc.ensureSpace(h + 6);
  var yTop = doc.y;
  doc.setFill(HV_LT[0], HV_LT[1], HV_LT[2]);
  doc.rect(x0, yTop, HV_PDF_CONTENT_W, h, true, false);
  doc.setFill(HV_CYAN[0], HV_CYAN[1], HV_CYAN[2]);
  doc.rect(x0, yTop, barW, h, true, false);
  doc.setFill(0, 0, 0);
  var tx = x0 + barW + pad;
  doc.setFill(HV_CYAN_DK[0], HV_CYAN_DK[1], HV_CYAN_DK[2]);
  doc.text(label, tx, yTop + pad + 8, true, 8.5);
  doc.setFill(0, 0, 0);
  doc.text(boldLine, tx, yTop + pad + 21, true, 10.5);
  var ly = yTop + pad + 21 + 14.5;
  for (var i = 0; i < bodyLines.length; i++) {
    doc.justLine(bodyLines[i], tx, ly, false, 10, innerW);
    ly += 14.5;
  }
  doc.y = yTop + h + 8;
}

/* Linha de total com fundo claro (sem régua cortando o texto). */
function hvTotalRow(doc, label, value) {
  var h = 20;
  doc.ensureSpace(h + 4);
  doc.setFill(HV_LT[0], HV_LT[1], HV_LT[2]);
  doc.rect(HV_PDF_MARGIN, doc.y, HV_PDF_CONTENT_W, h, true, false);
  doc.setFill(0, 0, 0);
  doc.text(label, HV_PDF_MARGIN + 8, doc.y + 14, true, 10.5);
  var tw = hvTextWidth(value, true, 10.5);
  doc.text(value, HV_PDF_MARGIN + HV_PDF_CONTENT_W - 8 - tw, doc.y + 14, true, 10.5);
  doc.y += h + 8;
}

/* Grade de dados bancários: 3 linhas × 2 colunas, rótulo + valor. */
function hvBankGrid(doc, m) {
  var cells = [
    ['BANCO', m.bank.bank, 'AGÊNCIA', m.bank.agency],
    ['CONTA', m.bank.account, 'TIPO DE CONTA', m.bank.accountType],
    ['NOME', m.bank.holder, 'CNPJ', m.company.cnpj]
  ];
  var rowH = 30, x0 = HV_PDF_MARGIN, colW = HV_PDF_CONTENT_W / 2;
  doc.ensureSpace(cells.length * rowH + 6);
  for (var r = 0; r < cells.length; r++) {
    var yTop = doc.y + r * rowH;
    for (var c = 0; c < 2; c++) {
      var cx = x0 + c * colW;
      var lab = cells[r][c * 2], val = cells[r][c * 2 + 1];
      doc.setFill(HV_GRAY[0], HV_GRAY[1], HV_GRAY[2]);
      doc.text(lab, cx, yTop + 10, true, 7.5);
      doc.setFill(0, 0, 0);
      doc.text(val, cx, yTop + 24, false, 10);
    }
    if (r < cells.length - 1) {
      doc.setStroke(0.85, 0.87, 0.90);
      doc.hline(x0, x0 + HV_PDF_CONTENT_W, yTop + rowH, 0.5);
      doc.setStroke(0, 0, 0);
    }
  }
  doc.y += cells.length * rowH + 6;
}

/* Página de assinaturas: cabeçalho, resumo do contrato, data, linhas
 * de assinatura a ~40% da altura (posição validada no Autentique:
 * SIGNATURE y=40) e testemunhas. As linhas NÃO podem sair de y≈40%. */
function hvSignatureBlock(doc, m) {
  doc.newPage();
  doc.heading('ASSINATURAS');
  doc.para('E, por estarem justas e contratadas, as partes assinam o presente ' +
    'instrumento em 2 (duas) vias de igual teor e forma, na presença das ' +
    'testemunhas abaixo.', 10.5, false, { gapAfter: 6, indent: HV_INDENT, justify: true });
  hvInfoBox(doc, 'RESUMO DO CONTRATO', 'Contrato nº ' + m.code + '  ·  ' + hvFmtBRL(m.total),
    'Evento: ' + m.eventName + ' — ' + hvFmtDate(m.startDate) + ' a ' + hvFmtDate(m.endDate) +
    ' — ' + m.venue + ', ' + m.eventCity + '. Contratante: ' + m.client.name + '.');
  /* A geometria abaixo é fixa: as linhas caem perto de y=40% da página. */
  if (doc.y < 270) doc.y = 270;
  var city = m.client.city || m.eventCity;
  var cityTxt = (city && city !== '—') ? city : 'São Paulo';
  doc.para(cityTxt + ', ' + hvFmtDateLong(m.today) + '.', 10.5, false, { gapAfter: 2 });
  doc.gap(52);
  var lineY = doc.y;
  var mid = HV_PDF_MARGIN + HV_PDF_CONTENT_W / 2;
  var colW = (HV_PDF_CONTENT_W - 40) / 2;
  var xL = HV_PDF_MARGIN, xR = mid + 20;
  doc.hline(xL, xL + colW, lineY, 0.7);
  doc.hline(xR, xR + colW, lineY, 0.7);
  /* % da altura a partir do topo (Autentique usa % a partir do topo). */
  doc.meta.signaturePage = doc.pages.length;
  doc.meta.signatureY = Math.round((lineY / HV_PDF_PAGE_H) * 100);
  doc.y = lineY + 16;
  doc.text(m.company.name.toUpperCase(), xL, doc.y, true, 9);
  doc.y += 13;
  doc.text('Locadora', xL, doc.y, false, 9);
  doc.text(m.client.name.toUpperCase(), xR, doc.y - 13, true, 9);
  doc.text('Locatária', xR, doc.y, false, 9);
  doc.y += 16;
  doc.text(m.company.name + ' — ' + m.company.email, xL, doc.y, false, 8);
  doc.y += 12;
  if (m.client.signerName && m.client.signerName !== '—') {
    doc.text('Por: ' + m.client.signerName, xR, doc.y - 12, false, 8);
  }
  /* Testemunhas. */
  doc.y += 34;
  doc.subheading('TESTEMUNHAS');
  var wY = doc.y + 46;
  doc.hline(xL, xL + colW, wY, 0.7);
  doc.hline(xR, xR + colW, wY, 0.7);
  doc.y = wY + 15;
  doc.text('Nome:', xL, doc.y, true, 9);
  doc.text('Nome:', xR, doc.y, true, 9);
  doc.y += 14;
  doc.text('CPF:', xL, doc.y, false, 9);
  doc.text('CPF:', xR, doc.y, false, 9);
  doc.y += 16;
}

/* ------------------------- montagem do contrato ------------------------- */

function hvRenderContract(doc, m) {
  /* ---- Faixa de cabeçalho + título ---- */
  hvHeaderBand(doc, m);
  doc.centered('CONTRATO DE LOCAÇÃO', true, 9, HV_CYAN_DK);
  doc.gap(2);
  doc.centered('INSTRUMENTO PARTICULAR DE CONTRATO DE LOCAÇÃO', true, 13.5, HV_NAVY);
  doc.gap(2);
  doc.centered('Contrato nº ' + m.code, true, 11);
  doc.gap(6);
  doc.para('Pelo presente instrumento particular, as partes abaixo qualificadas ' +
    'celebram o presente Contrato de Locação de Equipamentos e Prestação de ' +
    'Serviços, que se regerá pelas cláusulas e condições seguintes.', 10.5, false, { gapAfter: 6, indent: HV_INDENT, justify: true });

  /* ---- Partes ---- */
  var clientDocTxt = m.client.doc ? ('inscrita no ' + (m.client.docLabel || 'CPF/CNPJ') + ' sob o nº ' + m.client.doc + ', ') : '';
  hvInfoBox(doc, 'LOCADORA', m.company.name.toUpperCase(),
    'CNPJ ' + m.company.cnpj + ' — ' + m.company.address + '. E-mail ' + m.company.email +
    ' — Tel. ' + m.company.phone + ' — ' + m.company.site + '.');
  hvInfoBox(doc, 'LOCATÁRIA', m.client.name.toUpperCase(),
    clientDocTxt + 'endereço em ' + m.client.address +
    (m.client.city ? ', ' + m.client.city : '') + (m.client.state ? '/' + m.client.state : '') +
    '. E-mail ' + m.client.email + ' — Tel. ' + m.client.phone + '.');

  /* ---- Objeto ---- */
  doc.heading('CLÁUSULA 1ª — DO OBJETO');
  doc.para('1.1. A LOCADORA cede à LOCATÁRIA, a título de locação, os equipamentos ' +
    'holográficos e a prestação dos serviços descritos na proposta comercial ' +
    'anexa a este instrumento (Anexo I), para utilização no evento "' + m.eventName +
    '", no período de ' + hvFmtDate(m.startDate) + ' a ' + hvFmtDate(m.endDate) +
    ', no local ' + m.venue + ', ' + m.eventCity + '.', 10.5, false, { gapAfter: 6, indent: HV_INDENT, justify: true });
  doc.para('1.2. Os equipamentos permanecem de propriedade exclusiva da LOCADORA, ' +
    'devendo ser devolvidos ao final do evento nas mesmas condições em que foram ' +
    'entregues, ressalvado o desgaste decorrente do uso normal.', 10.5, false, { gapAfter: 6, indent: HV_INDENT, justify: true });

  /* ---- Itens ---- */
  doc.subheading('ITENS CONTRATADOS');
  if (m.items.length) {
    var rows = m.items.map(function (it) {
      return [it.name, String(it.qty), hvFmtBRL(it.daily), hvFmtBRL(it.total)];
    });
    doc.table(['Produto / Serviço', 'Qtd.', 'Diária', 'Total'],
      rows, [249, 50, 100, 100.28]);
  } else {
    doc.para('Conforme proposta comercial anexa (Anexo I).', 10.5, false, { gapAfter: 6, indent: HV_INDENT, justify: true });
  }

  /* ---- Valores ---- */
  doc.heading('CLÁUSULA 2ª — DO PREÇO E DAS CONDIÇÕES DE PAGAMENTO');
  doc.para('2.1. Pela locação e pelos serviços objeto deste contrato, a LOCATÁRIA ' +
    'pagará à LOCADORA o valor total de ' + hvFmtBRL(m.total) + ', nas seguintes ' +
    'condições:', 10.5, false, { gapAfter: 6, indent: HV_INDENT, justify: true });
  doc.valueRow('Diárias (locação + serviços)', hvFmtBRL(m.dailySubtotal), false);
  if (m.displacement) doc.valueRow('Deslocamento técnico', hvFmtBRL(m.displacement), false);
  if (m.production) doc.valueRow('Produção de hologramas', hvFmtBRL(m.production), false);
  if (m.discount) doc.valueRow('Desconto promocional', '− ' + hvFmtBRL(m.discount), false);
  doc.gap(2);
  hvTotalRow(doc, 'VALOR TOTAL DO CONTRATO', hvFmtBRL(m.total));
  var rows3 = [
    ['1ª parcela — sinal', '50% na assinatura deste contrato, para reserva da data', hvFmtBRL(m.parcel1)],
    ['2ª parcela — saldo', '50% até o dia anterior à montagem (' + hvFmtDate(m.secondDue) + ')', hvFmtBRL(m.parcel2)]
  ];
  doc.table(['Parcela', 'Condição', 'Valor'], rows3, [130, 269, 100.28]);
  doc.para('2.2. Os pagamentos serão efetuados via PIX ou TED, em favor da LOCADORA, ' +
    'nos dados bancários abaixo.', 10.5, false, { gapAfter: 6, indent: HV_INDENT, justify: true });

  /* ---- Dados bancários ---- */
  doc.subheading('DADOS BANCÁRIOS PARA PAGAMENTO (PIX / TED)');
  hvBankGrid(doc, m);

  /* ---- Cláusulas ---- */
  doc.heading('CLÁUSULA 3ª — DO ATRASO NO PAGAMENTO');
  doc.para('3.1. O atraso no pagamento de qualquer parcela sujeita a LOCATÁRIA à multa ' +
    'de 2% (dois por cento) sobre o valor devido, acrescida de juros de 1% (um por ' +
    'cento) ao mês e correção monetária pelo IGP-M, desde a data do vencimento até ' +
    'o efetivo pagamento.', 10.5, false, { gapAfter: 6, indent: HV_INDENT, justify: true });
  doc.para('3.2. A falta de pagamento da 2ª parcela até o dia anterior à montagem do ' +
    'evento faculta à LOCADORA suspender a execução dos serviços e a entrega dos ' +
    'equipamentos até a regularização, sem que isso constitua inadimplemento de ' +
    'sua parte.', 10.5, false, { gapAfter: 6, indent: HV_INDENT, justify: true });

  doc.heading('CLÁUSULA 4ª — DO CANCELAMENTO');
  doc.para('4.1. O valor pago a título de 1ª parcela constitui sinal, como arras ' +
    'confirmatórias, nos termos dos artigos 417 a 420 do Código Civil, confirmando ' +
    'a reserva da data e do equipamento para o período contratado e vinculando as ' +
    'partes ao cumprimento integral deste contrato.', 10.5, false, { gapAfter: 6, indent: HV_INDENT, justify: true });
  doc.para('4.2. Em caso de cancelamento pela LOCATÁRIA, aplicam-se as seguintes ' +
    'retenções sobre o sinal pago: (i) com mais de 30 (trinta) dias de antecedência ' +
    'do evento, reembolso integral do valor pago; (ii) entre 30 (trinta) e 15 ' +
    '(quinze) dias, retenção de 50% (cinquenta por cento) do sinal; (iii) entre 15 ' +
    '(quinze) e 7 (sete) dias, retenção de 75% (setenta e cinco por cento) do sinal; ' +
    '(iv) com menos de 7 (sete) dias, retenção de 100% (cem por cento) do sinal.', 10.5, false, { gapAfter: 6, indent: HV_INDENT, justify: true });

  doc.heading('CLÁUSULA 5ª — DOS DANOS AOS EQUIPAMENTOS');
  doc.para('5.1. A LOCATÁRIA responde pelos danos causados aos equipamentos por mau uso ' +
    'durante o período de locação. Em caso de dano irreparável ou perda do ' +
    'equipamento, a LOCATÁRIA indenizará a LOCADORA pelo valor de mercado do ' +
    'equipamento novo.', 10.5, false, { gapAfter: 6, indent: HV_INDENT, justify: true });

  doc.heading('CLÁUSULA 6ª — DAS UNIFILAS DE PROTEÇÃO');
  doc.para('6.1. O isolamento e a proteção do projetor por meio de unifilas são de ' +
    'responsabilidade da LOCADORA, que deverá providenciá-las e instalá-las antes ' +
    'do início do evento.', 10.5, false, { gapAfter: 6, indent: HV_INDENT, justify: true });

  /* ---- Nota legal + foro ---- */
  doc.heading('NOTA LEGAL');
  doc.para('A locação de bens móveis não sofre incidência de ISS, conforme a Súmula Vinculante 31 ' +
    'do Supremo Tribunal Federal, motivo pelo qual não é emitida NFS-e pela locação. ' +
    'A partir de 01/01/2027, a Lei Complementar 214/2025 (art. 60) exige documento fiscal ' +
    'eletrônico para a locação de bens móveis (código 99.04.01).', 10, false, { gapAfter: 6, indent: HV_INDENT, justify: true });

  doc.heading('DO FORO');
  doc.para('Fica eleito o foro do domicílio da LOCATÁRIA para dirimir quaisquer dúvidas ou ' +
    'controvérsias oriundas deste instrumento, com renúncia expressa a qualquer outro, por ' +
    'mais privilegiado que seja.', 10.5, false, { gapAfter: 6, indent: HV_INDENT, justify: true });

  /* ---- Assinaturas ---- */
  hvSignatureBlock(doc, m);

  /* ---- Anexo I ---- */
  doc.newPage();
  hvHeaderBand(doc, m);
  doc.centered('ANEXO', true, 9, HV_CYAN_DK);
  doc.gap(2);
  doc.centered('ANEXO I — PROPOSTA COMERCIAL', true, 13.5, HV_NAVY);
  doc.gap(2);
  doc.centered('Anexo ao Contrato nº ' + m.code, false, 10.5);
  doc.gap(8);
  doc.para('Evento: ' + m.eventName, 10.5, false, { gapAfter: 2 });
  doc.para('Período: ' + hvFmtDate(m.startDate) + ' a ' + hvFmtDate(m.endDate), 10.5, false, { gapAfter: 2 });
  doc.para('Local: ' + m.venue + ', ' + m.eventCity, 10.5, false, { gapAfter: 2 });
  doc.para('Contratante: ' + m.client.name + (m.client.doc ? ' — ' + (m.client.docLabel || 'CPF/CNPJ') + ' ' + m.client.doc : ''), 10.5, false, { gapAfter: 8 });
  if (m.items.length) {
    var rows2 = m.items.map(function (it) {
      return [it.name, String(it.qty), hvFmtBRL(it.daily), hvFmtBRL(it.total)];
    });
    doc.table(['Produto / Serviço', 'Qtd.', 'Diária', 'Total'],
      rows2, [249, 50, 100, 100.28]);
  }
  doc.valueRow('Diárias (locação + serviços)', hvFmtBRL(m.dailySubtotal), false);
  if (m.displacement) doc.valueRow('Deslocamento técnico', hvFmtBRL(m.displacement), false);
  if (m.production) doc.valueRow('Produção de hologramas', hvFmtBRL(m.production), false);
  if (m.discount) doc.valueRow('Desconto promocional', '− ' + hvFmtBRL(m.discount), false);
  doc.gap(2);
  hvTotalRow(doc, 'VALOR TOTAL', hvFmtBRL(m.total));
  doc.para('Pagamento: 50% na assinatura (' + hvFmtBRL(m.parcel1) + ') e 50% até o dia ' +
    'anterior à montagem (' + hvFmtDate(m.secondDue) + ' — ' + hvFmtBRL(m.parcel2) + '). ' +
    'Esta proposta é parte integrante do Contrato nº ' + m.code + '.', 10.5, false, { gapAfter: 6, indent: HV_INDENT, justify: true });
}

/* ------------------------- serialização PDF ----------------------------- */

function hvAssemblePdf(doc) {
  /* Rodapé em todas as páginas: régua + "HYPERVIEW | ..." à esquerda e
     "Página X de Y" à direita (antes de montar os objetos). */
  for (var p = 0; p < doc.pages.length; p++) {
    var left = 'HYPERVIEW  |  Hyperview Marketing e Eventos • CNPJ 49.904.720/0001-70';
    var right = 'Página ' + (p + 1) + ' de ' + doc.pages.length;
    var fy = HV_PDF_PAGE_H - 30;
    var y = HV_PDF_PAGE_H - fy;
    doc.pages[p].ops.push(
      HV_PDF_MARGIN.toFixed(2) + ' ' + y.toFixed(2) + ' m ' +
      (HV_PDF_MARGIN + HV_PDF_CONTENT_W).toFixed(2) + ' ' + y.toFixed(2) +
      ' l 0.5 w 0.75 0.78 0.82 RG S\n');
    doc.pages[p].ops.push('0.36 0.42 0.51 rg\n');
    doc.pages[p].ops.push(
      hvPdfTextOp(left, HV_PDF_MARGIN, fy + 12, 'F1', 8));
    var rw = hvTextWidth(right, false, 8);
    doc.pages[p].ops.push(
      hvPdfTextOp(right, HV_PDF_MARGIN + HV_PDF_CONTENT_W - rw, fy + 12, 'F1', 8));
  }

  var objects = []; /* strings ASCII */
  objects.push('<< /Type /Catalog /Pages 2 0 R >>');
  var kids = [];
  for (var i = 0; i < doc.pages.length; i++) kids.push((5 + i * 2) + ' 0 R');
  objects.push('<< /Type /Pages /Kids [' + kids.join(' ') + '] /Count ' + doc.pages.length + ' >>');
  objects.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  objects.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
  for (var j = 0; j < doc.pages.length; j++) {
    var content = doc.pages[j].ops.join('');
    var stream = '<< /Length ' + content.length + ' >>\nstream\n' + content + 'endstream';
    objects.push('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ' + HV_PDF_PAGE_W + ' ' +
      HV_PDF_PAGE_H + '] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ' +
      (6 + j * 2) + ' 0 R >>');
    objects.push(stream);
  }

  var chunks = [];
  var offsets = [0];
  var pos = 0;
  function pushStr(s) {
    var b = new TextEncoder().encode(s);
    chunks.push(b);
    pos += b.length;
  }
  pushStr('%PDF-1.4\n');
  for (var k = 0; k < objects.length; k++) {
    offsets.push(pos);
    pushStr((k + 1) + ' 0 obj\n' + objects[k] + '\nendobj\n');
  }
  var xrefPos = pos;
  var xref = 'xref\n0 ' + (objects.length + 1) + '\n0000000000 65535 f \n';
  for (var n = 1; n <= objects.length; n++) {
    xref += ('0000000000' + offsets[n]).slice(-10) + ' 00000 n \n';
  }
  xref += 'trailer\n<< /Size ' + (objects.length + 1) +
    ' /Root 1 0 R >>\nstartxref\n' + xrefPos + '\n%%EOF';
  pushStr(xref);

  var total = 0;
  chunks.forEach(function (c) { total += c.length; });
  var out = new Uint8Array(total);
  var at = 0;
  chunks.forEach(function (c) { out.set(c, at); at += c.length; });
  return out;
}

/* --------------------------- API pública -------------------------------- */

var HV_PDF_LAST_META = { pages: 0, signaturePage: 0, signatureY: 40 };

function generateContractPDF(contract, proposal, client, settings) {
  var m = hvBuildModel(contract, proposal, client, settings);
  var doc = hvNewPdfDoc();
  doc.newPage();
  hvRenderContract(doc, m);
  var bytes = hvAssemblePdf(doc);
  HV_PDF_LAST_META = {
    pages: doc.pages.length,
    signaturePage: doc.meta.signaturePage || doc.pages.length,
    signatureY: doc.meta.signatureY || 40
  };
  return bytes;
}

/* ------------------------- PDF da proposta ------------------------------ */
/* Proposta comercial no template aprovado (template-orcamento-hyperview.pdf,
 * ex. preenchido PROP-2026-0200): mesmas seções, valores e condições, no
 * mesmo tema do PDF do contrato (faixa azul-marinho, caixas, tabelas),
 * reaproveitando o maquinário do contrato — o Worker está no teto de
 * 128 KiB do argv do CLI e não cabe um segundo motor de layout. Expõe
 * generateProposalPDF(proposal, client, settings) -> Uint8Array. */

function hvProposalDays(p) {
  var s = hvParseDate(hvPick(p, 'start_date', 'startDate'));
  var e = hvParseDate(hvPick(p, 'end_date', 'endDate'));
  if (!s || !e) return 1;
  return Math.max(1, Math.round((e.getTime() - s.getTime()) / 86400000) + 1);
}
function hvProposalCity(loc) {
  var parts = String(loc || '').split('—').map(function (s) { return s.trim(); }).filter(Boolean);
  if (!parts.length) return '—';
  var c = parts.length > 1 ? (/^[A-Za-z]{2}$/.test(parts[1]) ? parts[0] : parts[1]) : parts[0];
  return (c || '—').replace(/\/[A-Za-z]{2}\s*$/, '').trim() || '—';
}
function hvBuildProposalModel(proposal, client, settings) {
  proposal = proposal || {};
  var days = hvProposalDays(proposal);
  var city = hvProposalCity(hvPick(proposal, 'event_location', 'eventLocation') || '');
  var items = (hvPick(proposal, 'items') || []).map(function (it) {
    var q = hvNum(hvPick(it, 'quantity', 'qty'), 1);
    var d = hvNum(hvPick(it, 'daily_rate', 'dailyRate', 'unit_price', 'unitPrice', 'price'), 0);
    return { product: hvPick(it, 'product', 'name', 'description') || '—', quantity: q, daily_rate: d, total: q * d * days };
  });
  var p2 = Object.assign({}, proposal, { items: items,
    displacement: hvNum(proposal.travel_costs, 0), production: hvNum(proposal.production_costs, 0),
    venue: hvPick(proposal, 'event_location', 'eventLocation') || '', city: city });
  var m = hvBuildModel({ code: proposal.code || '—' }, p2, client, settings);
  m.days = days;
  m.emission = hvParseDate(hvPick(proposal, 'created_at', 'createdAt')) || m.today;
  m.validDays = proposal.valid_until ? Math.max(0, Math.round((hvParseDate(proposal.valid_until).getTime() - m.emission.getTime()) / 86400000)) : null;
  m.propCode = proposal.code || '—';
  m.eventDesc = hvPick(proposal, 'event_description', 'eventDescription') || '';
  m.cityShort = city;
  m.prodNames = items.map(function (it) { return it.product; }).join(', ');
  m.hasTalk = items.some(function (it) { return /talk/i.test(it.product); });
  var prod1 = items.length === 1 ? items[0].product : '';
  var art = /talk/i.test(prod1) ? 'do ' : (/bag|mochila/i.test(prod1) ? 'da ' : 'de ');
  m.heroTitle = prod1 ? 'Locação ' + art + prod1 + (city !== '—' ? ' em ' + city : '') : 'Locação de equipamentos holográficos';
  m.heroSub = m.eventDesc || ('Locação para exibição de ' + hvFmtDate(m.startDate) + ' a ' + hvFmtDate(m.endDate) + '.');
  return m;
}

function hvRenderProposal(doc, m) {
  hvHeaderBand(doc, m);
  doc.centered('PROPOSTA COMERCIAL', true, 9, HV_CYAN_DK);
  doc.gap(2);
  doc.centered(m.heroTitle.toUpperCase(), true, 13.5, HV_NAVY);
  doc.gap(2);
  doc.centered('Proposta nº ' + m.propCode + '  ·  Emissão ' + hvFmtDate(m.emission) + (m.validDays !== null ? '  ·  Validade ' + m.validDays + ' dias' : ''), true, 10.5);
  doc.gap(6);
  doc.para(m.heroSub, 10.5, false, { gapAfter: 6, indent: HV_INDENT, justify: true });
  hvInfoBox(doc, 'CONTRATADA', m.company.name.toUpperCase(),
    'CNPJ ' + m.company.cnpj + ' — ' + m.company.address + '. E-mail ' + m.company.email + ' — Tel. ' + m.company.phone + ' — ' + m.company.site + '.');
  hvInfoBox(doc, 'CLIENTE / CONTRATANTE', m.client.name.toUpperCase(),
    (m.client.doc ? 'Inscrita no ' + (m.client.docLabel || 'CPF/CNPJ') + ' sob o nº ' + m.client.doc + ', ' : '') +
    'endereço em ' + m.client.address + (m.client.city ? ', ' + m.client.city : '') + (m.client.state ? '/' + m.client.state : '') +
    '. Tel. ' + m.client.phone + (m.client.email !== '—' ? ' — E-mail: ' + m.client.email : '') + '.');
  doc.heading('PERÍODO DE CONTRATAÇÃO E LOCAL');
  doc.table(['Data inicial', 'Data final', 'Diárias', 'Local / Cidade'],
    [[hvFmtDate(m.startDate), hvFmtDate(m.endDate), String(m.days), m.venue !== '—' ? m.venue : m.cityShort]],
    [100, 100, 80, 173.55]);
  var desc = m.eventDesc || ('Locação de ' + (m.prodNames || 'equipamentos holográficos') + ' — ' + m.cityShort + ', ' + hvFmtDate(m.startDate) + ' a ' + hvFmtDate(m.endDate) + '.');
  doc.para('Descrição do evento / projeto: ' + desc, 10.5, false, { gapAfter: 6, indent: HV_INDENT, justify: true });
  doc.heading('ITENS DE LOCAÇÃO — CUSTO POR DIÁRIA');
  if (m.items.length) {
    var rows = m.items.map(function (it) { return [it.name, String(it.qty), hvFmtBRL(it.daily), hvFmtBRL(it.total)]; });
    doc.table(['Produto / Descrição', 'Qtd.', 'Valor da diária', 'Subtotal'], rows, [210, 45, 95, 103.55]);
    if (m.items.length === 1) {
      var it0 = m.items[0];
      doc.para('Subtotal de cada item = quantidade × valor da diária × número de diárias contratadas: ' + it0.qty + ' × ' + hvFmtBRL(it0.daily) + ' × ' + m.days + ' = ' + hvFmtBRL(it0.total) + '.', 9, false, { gapAfter: 6, indent: HV_INDENT, justify: true });
    }
  } else {
    doc.para('Conforme descrição do evento.', 10.5, false, { gapAfter: 6, indent: HV_INDENT, justify: true });
  }
  if (m.hasTalk) {
    doc.para('Requisitos de instalação — HyperTalk: é necessário isolar ou cercar o projetor holográfico com unifilas para proteção dos ventiladores holográficos. As unifilas são de responsabilidade do locador (Hyperview), que as fornece e instala. 5 unifilas em pentágono (6 m²) ou, junto à parede, 4 unifilas (4 m²).', 10, false, { gapAfter: 6, indent: HV_INDENT, justify: true });
  }
  doc.heading('INVESTIMENTO');
  doc.para('O que está incluído: locação de ' + (m.prodNames || 'equipamentos holográficos') + ' pelo período contratado, produção do holograma, deslocamento técnico em valor global e as unifilas de isolamento, fornecidas e montadas pelo locador (Hyperview). Instalação e testes no local antes do início do evento.', 10.5, false, { gapAfter: 6, indent: HV_INDENT, justify: true });
  doc.valueRow('Subtotal das locações', hvFmtBRL(m.dailySubtotal), false);
  if (m.displacement) doc.valueRow('Deslocamento técnico', hvFmtBRL(m.displacement), false);
  if (m.production) doc.valueRow('Produção do holograma', hvFmtBRL(m.production), false);
  if (m.discount) {
    var dpct = m.dailySubtotal ? Math.round(m.discount / m.dailySubtotal * 100) : 0;
    doc.valueRow('Desconto promocional' + (dpct ? ' (' + dpct + '% sobre as diárias)' : ''), '- ' + hvFmtBRL(m.discount), false);
  }
  doc.gap(2);
  hvTotalRow(doc, 'VALOR TOTAL', hvFmtBRL(m.total));
  doc.heading('DESLOCAMENTO TÉCNICO');
  doc.para('O deslocamento técnico para ' + m.cityShort + ' é cobrado em um único valor global, já incluído no total desta proposta. Não há cobrança separada por item de deslocamento.', 10.5, false, { gapAfter: 6, indent: HV_INDENT, justify: true });
  doc.valueRow('Deslocamento técnico (valor global)', hvFmtBRL(m.displacement), true);
  doc.heading('FORMAS DE PAGAMENTO');
  doc.para('PIX — Beneficiário: ' + m.company.name + ' — CNPJ ' + m.company.cnpj + '.', 10.5, false, { gapAfter: 6, indent: HV_INDENT, justify: true });
  doc.para('Fatura de locação — emitida conforme a condição de pagamento desta proposta.', 10.5, false, { gapAfter: 6, indent: HV_INDENT, justify: true });
  doc.para('Cartão de crédito — conforme a condição fechada com o cliente na aprovação.', 10.5, false, { gapAfter: 6, indent: HV_INDENT, justify: true });
  doc.para('Depósito e stablecoins — depósito em conta corrente ou pagamento em stablecoins, conforme combinado.', 10.5, false, { gapAfter: 6, indent: HV_INDENT, justify: true });
  doc.para('Condição de pagamento: 50% do valor total da proposta — ' + hvFmtBRL(m.parcel1) + ' — para reserva da data, pagos na aprovação desta proposta. O restante — ' + hvFmtBRL(m.parcel2) + ' — deve ser pago até o dia anterior à montagem do evento, em ' + hvFmtDate(m.secondDue) + '. A reserva da data é confirmada após o pagamento da primeira parcela.', 10.5, false, { gapAfter: 6, indent: HV_INDENT, justify: true });
  doc.subheading('DADOS BANCÁRIOS PARA PAGAMENTO (PIX / TED)');
  hvBankGrid(doc, m);
  doc.heading('COMO FUNCIONA');
  doc.para('01. Aprovação — o cliente aprova a proposta e assina o aceite abaixo.', 10.5, false, { gapAfter: 6, indent: HV_INDENT, justify: true });
  doc.para('02. Reserva da data — o pagamento de 50% do valor confirma a reserva do equipamento.', 10.5, false, { gapAfter: 6, indent: HV_INDENT, justify: true });
  doc.para('03. Produção — criação e conversão do vídeo em holograma no prazo combinado.', 10.5, false, { gapAfter: 6, indent: HV_INDENT, justify: true });
  doc.para('04. Evento — transporte, instalação, testes e operação no local, em ' + m.cityShort + '.', 10.5, false, { gapAfter: 6, indent: HV_INDENT, justify: true });
  doc.heading('CONDIÇÕES GERAIS');
  var valTxt = m.validDays !== null
    ? 'Validade desta proposta: ' + m.validDays + ' dias a partir da emissão (' + hvFmtDate(m.emission) + '); após esse prazo, valores e disponibilidade devem ser reconfirmados.'
    : 'Validade conforme o cabeçalho; após esse prazo, valores e disponibilidade devem ser reconfirmados.';
  ['O deslocamento técnico é cobrado em valor global, já incluído no valor total desta proposta.',
   'Estão incluídos: locação, frete, instalação, produção e conversão do conteúdo em holograma.',
   valTxt,
   'O cliente deve garantir ponto de energia de 220 V / 10 A e espaço adequado para a área isolada. O isolamento do equipamento com unifilas é de responsabilidade do locador (Hyperview).',
   'Alterações de data, local ou número de diárias podem gerar ajuste de valores; cancelamentos e remanejamentos seguem a condição combinada na aprovação desta proposta.',
   'As unifilas de isolamento do projetor são de responsabilidade do locador (Hyperview), que as fornece e instala.'
  ].forEach(function (t) {
    doc.para('•  ' + t, 10.5, false, { gapAfter: 6, indent: HV_INDENT, justify: true });
  });
  doc.heading('ACEITE E ASSINATURAS');
  doc.para('E, por estarem de acordo com os termos desta proposta, as partes assinam o aceite abaixo.', 10.5, false, { gapAfter: 6, indent: HV_INDENT, justify: true });
  var city = m.client.city || m.eventCity;
  var cityTxt = (city && city !== '—') ? city : 'São Paulo';
  doc.para(cityTxt + ', ' + hvFmtDateLong(m.today) + '.', 10.5, false, { gapAfter: 2 });
  doc.gap(52);
  var lineY = doc.y;
  var mid = HV_PDF_MARGIN + HV_PDF_CONTENT_W / 2;
  var colW = (HV_PDF_CONTENT_W - 40) / 2;
  var xL = HV_PDF_MARGIN, xR = mid + 20;
  doc.hline(xL, xL + colW, lineY, 0.7);
  doc.hline(xR, xR + colW, lineY, 0.7);
  doc.y = lineY + 16;
  doc.text(m.company.name.toUpperCase(), xL, doc.y, true, 9);
  doc.y += 13;
  doc.text('Contratada — assinatura e data', xL, doc.y, false, 9);
  doc.text(m.client.name.toUpperCase(), xR, doc.y - 13, true, 9);
  doc.text('Cliente — aceite, assinatura e data', xR, doc.y, false, 9);
  doc.y += 16;
}

function generateProposalPDF(proposal, client, settings) {
  var m = hvBuildProposalModel(proposal, client, settings);
  var doc = hvNewPdfDoc();
  doc.newPage();
  hvRenderProposal(doc, m);
  return hvAssemblePdf(doc);
}

/* Mesmo conteúdo em HTML estilizado (pré-visualização no CRM) — mesmo
 * tema do PDF: faixa azul-marinho, caixas das partes, tabelas e total. */
function contractPreviewHtml(contract, proposal, client, settings) {
  var m = hvBuildModel(contract, proposal, client, settings);
  var e = hvEscapeHtml;
  var itemsHtml = m.items.map(function (it) {
    return '<tr><td>' + e(it.name) + '</td><td style="text-align:center">' + it.qty +
      '</td><td style="text-align:right">' + e(hvFmtBRL(it.daily)) +
      '</td><td style="text-align:right"><strong>' + e(hvFmtBRL(it.total)) + '</strong></td></tr>';
  }).join('');
  function moneyRows() {
    var r = '<tr><td>Diárias (locação + serviços)</td><td style="text-align:right">' + e(hvFmtBRL(m.dailySubtotal)) + '</td></tr>';
    if (m.displacement) r += '<tr><td>Deslocamento técnico</td><td style="text-align:right">' + e(hvFmtBRL(m.displacement)) + '</td></tr>';
    if (m.production) r += '<tr><td>Produção de hologramas</td><td style="text-align:right">' + e(hvFmtBRL(m.production)) + '</td></tr>';
    if (m.discount) r += '<tr><td>Desconto promocional</td><td style="text-align:right">− ' + e(hvFmtBRL(m.discount)) + '</td></tr>';
    return r;
  }
  function parcelTable() {
    return '<table style="width:100%;border-collapse:collapse;margin:8px 0 12px"><thead><tr style="background:#17233f;color:#fff">' +
      '<th style="text-align:left;padding:7px 8px">Parcela</th><th style="text-align:left;padding:7px 8px">Condição</th>' +
      '<th style="text-align:right;padding:7px 8px">Valor</th></tr></thead><tbody>' +
      '<tr style="border-bottom:1px solid #d7e0ee"><td style="padding:7px 8px"><strong>1ª parcela — sinal</strong></td>' +
      '<td style="padding:7px 8px">50% na assinatura deste contrato, para reserva da data</td>' +
      '<td style="text-align:right;padding:7px 8px"><strong>' + e(hvFmtBRL(m.parcel1)) + '</strong></td></tr>' +
      '<tr><td style="padding:7px 8px"><strong>2ª parcela — saldo</strong></td>' +
      '<td style="padding:7px 8px">50% até o dia anterior à montagem (' + e(hvFmtDate(m.secondDue)) + ')</td>' +
      '<td style="text-align:right;padding:7px 8px"><strong>' + e(hvFmtBRL(m.parcel2)) + '</strong></td></tr>' +
      '</tbody></table>';
  }
  function bankGrid() {
    function cell(l, v) {
      return '<div><div style="font-size:11px;color:#5b6b82;font-weight:700">' + l +
        '</div><div>' + v + '</div></div>';
    }
    return '<div style="display:grid;grid-template-columns:1fr 1fr;gap:10px 16px;margin:8px 0 12px">' +
      cell('BANCO', e(m.bank.bank)) + cell('AGÊNCIA', e(m.bank.agency)) +
      cell('CONTA', e(m.bank.account)) + cell('TIPO DE CONTA', e(m.bank.accountType)) +
      cell('NOME', e(m.bank.holder)) + cell('CNPJ', e(m.company.cnpj)) + '</div>';
  }
  function partyBox(label, name, body) {
    return '<div style="background:#f2f5f8;border-left:3px solid #0891b2;padding:12px 14px;margin:0 0 10px">' +
      '<div style="color:#0e7490;font-weight:700;font-size:12px">' + label + '</div>' +
      '<div style="font-weight:700;margin:2px 0">' + name + '</div>' +
      '<div style="font-size:14px">' + body + '</div></div>';
  }
  var city = (m.client.city && m.client.city !== '—') ? m.client.city : (m.eventCity !== '—' ? m.eventCity : 'São Paulo');
  var H3 = ' style="color:#17233f;border-bottom:1px solid #17233f;padding-bottom:4px"';
  return '' +
  '<div style="font-family:Helvetica,Arial,sans-serif;color:#111827;max-width:760px;margin:0 auto;padding:24px;line-height:1.5">' +
  '<style>.bp{text-align:justify;text-indent:1.25cm;line-height:1.5;margin:0 0 6pt}</style>' +
  '<div style="background:#17233f;color:#fff;padding:18px 20px;display:flex;justify-content:space-between;align-items:center">' +
  '<div><div style="font-size:24px;font-weight:800;letter-spacing:1px">HYPERVIEW</div>' +
  '<div style="font-size:11px;letter-spacing:2px">HOLOGRAMAS PARA EVENTOS</div></div>' +
  '<div style="text-align:right;font-size:12px;line-height:1.5">' + e(m.company.name) + '<br>CNPJ ' + e(m.company.cnpj) +
  ' · Tel. ' + e(m.company.phone) + '<br>E-mail ' + e(m.company.email) + ' · ' + e(m.company.site) + '</div></div>' +
  '<div style="height:3px;background:#0891b2"></div>' +
  '<p style="text-align:center;color:#0e7490;font-weight:700;font-size:13px;margin:20px 0 4px">CONTRATO DE LOCAÇÃO</p>' +
  '<h2 style="text-align:center;color:#17233f;font-size:18px;margin:0 0 4px">INSTRUMENTO PARTICULAR DE CONTRATO DE LOCAÇÃO</h2>' +
  '<p style="text-align:center"><strong>Contrato nº ' + e(m.code) + '</strong></p>' +
  '<p class="bp">Pelo presente instrumento particular, as partes abaixo qualificadas celebram o presente Contrato de Locação de ' +
  'Equipamentos e Prestação de Serviços, que se regerá pelas cláusulas e condições seguintes.</p>' +
  partyBox('LOCADORA', e(m.company.name.toUpperCase()),
    'CNPJ ' + e(m.company.cnpj) + ' — ' + e(m.company.address) + '. E-mail ' + e(m.company.email) +
    ' — Tel. ' + e(m.company.phone) + ' — ' + e(m.company.site) + '.') +
  partyBox('LOCATÁRIA', e(m.client.name.toUpperCase()),
    (m.client.doc ? 'Inscrita no ' + e(m.client.docLabel || 'CPF/CNPJ') + ' sob o nº ' + e(m.client.doc) + ', ' : '') +
    'endereço em ' + e(m.client.address) + (m.client.city ? ', ' + e(m.client.city) : '') + (m.client.state ? '/' + e(m.client.state) : '') +
    '. E-mail ' + e(m.client.email) + ' — Tel. ' + e(m.client.phone) + '.') +
  '<h3' + H3 + '>CLÁUSULA 1ª — DO OBJETO</h3>' +
  '<p class="bp"><strong>1.1.</strong> A LOCADORA cede à LOCATÁRIA, a título de locação, os equipamentos holográficos e a prestação dos serviços ' +
  'descritos na proposta comercial anexa (Anexo I), para utilização no evento "' + e(m.eventName) + '", no período de ' +
  e(hvFmtDate(m.startDate)) + ' a ' + e(hvFmtDate(m.endDate)) + ', no local ' + e(m.venue) + ', ' + e(m.eventCity) + '.</p>' +
  '<p class="bp"><strong>1.2.</strong> Os equipamentos permanecem de propriedade exclusiva da LOCADORA, devendo ser devolvidos ao final do evento ' +
  'nas mesmas condições em que foram entregues, ressalvado o desgaste decorrente do uso normal.</p>' +
  '<h3' + H3 + '>ITENS CONTRATADOS</h3>' +
  '<table style="width:100%;border-collapse:collapse"><thead><tr style="background:#17233f;color:#fff">' +
  '<th style="text-align:left;padding:7px 8px">Produto / Serviço</th><th style="padding:7px 8px">Qtd.</th>' +
  '<th style="text-align:right;padding:7px 8px">Diária</th><th style="text-align:right;padding:7px 8px">Total</th></tr></thead>' +
  '<tbody>' + (itemsHtml || '<tr><td colspan="4">Conforme proposta comercial anexa (Anexo I).</td></tr>') + '</tbody></table>' +
  '<h3' + H3 + '>CLÁUSULA 2ª — DO PREÇO E DAS CONDIÇÕES DE PAGAMENTO</h3>' +
  '<p class="bp"><strong>2.1.</strong> Pela locação e pelos serviços objeto deste contrato, a LOCATÁRIA pagará à LOCADORA o valor total de ' +
  '<strong>' + e(hvFmtBRL(m.total)) + '</strong>, nas seguintes condições:</p>' +
  '<table style="width:100%;border-collapse:collapse"><tbody>' + moneyRows() + '</tbody></table>' +
  '<div style="background:#f2f5f8;padding:8px 10px;display:flex;justify-content:space-between;margin:4px 0 8px">' +
  '<strong>VALOR TOTAL DO CONTRATO</strong><strong>' + e(hvFmtBRL(m.total)) + '</strong></div>' +
  parcelTable() +
  '<p class="bp"><strong>2.2.</strong> Os pagamentos serão efetuados via PIX ou TED, em favor da LOCADORA, nos dados bancários abaixo.</p>' +
  '<h3' + H3 + '>DADOS BANCÁRIOS PARA PAGAMENTO (PIX / TED)</h3>' + bankGrid() +
  '<h3' + H3 + '>CLÁUSULA 3ª — DO ATRASO NO PAGAMENTO</h3>' +
  '<p class="bp"><strong>3.1.</strong> O atraso no pagamento sujeita a LOCATÁRIA à multa de 2% sobre o valor devido, acrescida de juros de 1% ao mês e correção pelo IGP-M, desde a data do vencimento até o efetivo pagamento.</p>' +
  '<p class="bp"><strong>3.2.</strong> A falta de pagamento da 2ª parcela até o dia anterior à montagem do evento faculta à LOCADORA suspender a execução dos serviços e a entrega dos equipamentos até a regularização, sem que isso constitua inadimplemento de sua parte.</p>' +
  '<h3' + H3 + '>CLÁUSULA 4ª — DO CANCELAMENTO</h3>' +
  '<p class="bp"><strong>4.1.</strong> O valor pago a título de 1ª parcela constitui sinal, como arras confirmatórias, nos termos dos artigos 417 a 420 do Código Civil, confirmando a reserva da data e do equipamento para o período contratado.</p>' +
  '<p class="bp"><strong>4.2.</strong> Em caso de cancelamento: mais de 30 dias, reembolso integral; 30–15 dias, retenção de 50% do sinal; 15–7 dias, retenção de 75% do sinal; menos de 7 dias, retenção de 100% do sinal.</p>' +
  '<h3' + H3 + '>CLÁUSULA 5ª — DOS DANOS AOS EQUIPAMENTOS</h3>' +
  '<p class="bp"><strong>5.1.</strong> A LOCATÁRIA responde por danos por mau uso. Dano irreparável ou perda: indenização pelo valor de mercado do equipamento novo.</p>' +
  '<h3' + H3 + '>CLÁUSULA 6ª — DAS UNIFILAS DE PROTEÇÃO</h3>' +
  '<p class="bp"><strong>6.1.</strong> O isolamento e a proteção do projetor por meio de unifilas são de responsabilidade da LOCADORA.</p>' +
  '<h3' + H3 + '>NOTA LEGAL</h3>' +
  '<p class="bp">A locação de bens móveis não sofre incidência de ISS (Súmula Vinculante 31 do STF); não é emitida NFS-e pela locação. ' +
  'A partir de 01/01/2027, a LC 214/2025 (art. 60) exige documento fiscal eletrônico para a locação de bens móveis (código 99.04.01).</p>' +
  '<h3' + H3 + '>DO FORO</h3>' +
  '<p class="bp">Fica eleito o foro do domicílio da LOCATÁRIA.</p>' +
  '<h3' + H3 + '>ASSINATURAS</h3>' +
  '<p class="bp">E, por estarem justas e contratadas, as partes assinam o presente instrumento em 2 (duas) vias de igual teor e forma, na presença das testemunhas abaixo.</p>' +
  '<p style="margin-top:24px">' + e(city) + ', ' + e(hvFmtDateLong(m.today)) + '.</p>' +
  '<div style="display:flex;gap:40px;margin-top:64px">' +
  '<div style="flex:1;border-top:1px solid #111827;padding-top:8px"><strong>' + e(m.company.name.toUpperCase()) + '</strong><br>Locadora</div>' +
  '<div style="flex:1;border-top:1px solid #111827;padding-top:8px"><strong>' + e(m.client.name.toUpperCase()) + '</strong><br>Locatária' + (m.client.signerName && m.client.signerName !== '—' ? '<br>Por: ' + e(m.client.signerName) : '') + '</div>' +
  '</div>' +
  '<h3' + H3 + '>TESTEMUNHAS</h3>' +
  '<div style="display:flex;gap:40px;margin-top:48px">' +
  '<div style="flex:1;border-top:1px solid #111827;padding-top:8px"><strong>Nome:</strong><br>CPF:</div>' +
  '<div style="flex:1;border-top:1px solid #111827;padding-top:8px"><strong>Nome:</strong><br>CPF:</div>' +
  '</div>' +
  '<hr style="margin:32px 0">' +
  '<h2 style="text-align:center;color:#17233f;font-size:18px">ANEXO I — PROPOSTA COMERCIAL</h2>' +
  '<p style="text-align:center">Anexo ao Contrato nº ' + e(m.code) + '. Evento: ' + e(m.eventName) + ' — ' +
  e(hvFmtDate(m.startDate)) + ' a ' + e(hvFmtDate(m.endDate)) + ' — ' + e(m.venue) + ', ' + e(m.eventCity) + '.</p>' +
  '<table style="width:100%;border-collapse:collapse"><tbody>' + moneyRows() + '</tbody></table>' +
  '<div style="background:#f2f5f8;padding:8px 10px;display:flex;justify-content:space-between;margin:4px 0 8px">' +
  '<strong>VALOR TOTAL</strong><strong>' + e(hvFmtBRL(m.total)) + '</strong></div>' +
  '<p class="bp">Pagamento: 50% na assinatura (' + e(hvFmtBRL(m.parcel1)) + ') e 50% até o dia anterior à montagem (' +
  e(hvFmtDate(m.secondDue)) + ' — ' + e(hvFmtBRL(m.parcel2)) + '). Esta proposta é parte integrante do Contrato nº ' + e(m.code) + '.</p>' +
  '<div style="border-top:1px solid #d7e0ee;margin-top:24px;padding-top:8px;font-size:12px;color:#5b6b82;display:flex;justify-content:space-between">' +
  '<span>HYPERVIEW | Hyperview Marketing e Eventos • CNPJ 49.904.720/0001-70</span></div>' +
  '</div>';
}
