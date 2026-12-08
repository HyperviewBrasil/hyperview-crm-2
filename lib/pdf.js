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
  var dd = String(clientDoc).replace(/\D/g, '');
  if (dd.length === 14) clientDoc = dd.replace(/(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})/, '$1.$2.$3/$4-$5');
  else if (dd.length === 11) clientDoc = dd.replace(/(\d{3})(\d{3})(\d{3})(\d{2})/, '$1.$2.$3-$4');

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
    topMargin: HV_PDF_TOP, /* margem superior (a proposta usa 18 mm) */
    headerFn: null,     /* cabeçalho enxuto das páginas 2+ (só a proposta usa) */
    images: [],         /* JPEGs registrados: [{ bytes, w, h }] -> /Im1, /Im2... */
    meta: { pages: 0, signaturePage: 0, signatureY: 40 },

    newPage: function () {
      this.page = { ops: [] };
      this.pages.push(this.page);
      this.y = this.topMargin;
      this.meta.pages = this.pages.length;
      if (this.headerFn) this.headerFn();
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
    sg: function (g) { this.op(g + ' G\n'); },

    heading: function (text, size) {
      /* Título de cláusula: azul-marinho em negrito + régua fina abaixo. */
      size = size || 11.5;
      this.ensureSpace(size * 2.2);
      this.gap(8);
      this.setFill(HV_NAVY[0], HV_NAVY[1], HV_NAVY[2]);
      this.text(text, HV_PDF_MARGIN, this.y, true, size);
      this.setGray(0);
      this.y += size * 1.25;
      this.setStroke(HV_NAVY[0], HV_NAVY[1], HV_NAVY[2]);
      this.hline(HV_PDF_MARGIN, HV_PDF_MARGIN + HV_PDF_CONTENT_W, this.y, 0.7);
      this.sg(0);
      this.y += 9;
    },
    subheading: function (text) {
      this.ensureSpace(22);
      this.setFill(HV_NAVY[0], HV_NAVY[1], HV_NAVY[2]);
      this.text(text, HV_PDF_MARGIN, this.y, true, 10.5);
      this.setGray(0);
      this.y += 17;
    },
    /* Texto centralizado na largura do conteúdo. */
    centered: function (str, bold, size, color) {
      var tw = hvTextWidth(str, bold, size);
      var x = HV_PDF_MARGIN + (HV_PDF_CONTENT_W - tw) / 2;
      if (color) this.setFill(color[0], color[1], color[2]);
      this.text(str, x, this.y, bold, size);
      if (color) this.setGray(0);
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
      this.setGray(1);
      var cx = x0;
      for (var c = 0; c < headers.length; c++) {
        this.text(headers[c], cx + 6, yTop + 13.5, true, 9.5);
        cx += colWidths[c];
      }
      this.setGray(0);
      var y = yTop + headH;
      for (var r = 0; r < rows.length; r++) {
        if (r % 2 === 1) {
          this.setFill(0.95, 0.96, 0.98);
          this.rect(x0, y, HV_PDF_CONTENT_W, rowH, true, false);
          this.setGray(0);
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
      this.sg(0);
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
    },
    /* Título de seção do template de proposta: barra cinza claro com o
     * texto em negrito (nunca o título azul-marinho do contrato). */
    secTitle: function (text) {
      var h = 20;
      this.ensureSpace(h + 14);
      this.setGray(0.957);
      this.sg(0.89);
      this.rect(HV_PDF_MARGIN, this.y, HV_PDF_CONTENT_W, h, true, true);
      this.sg(0);
      this.setGray(0.05);
      this.text(text, HV_PDF_MARGIN + 10, this.y + 13.5, true, 10.5);
      this.setGray(0);
      this.y += h + 7;
    },
    /* Barra branca de título dentro de uma caixa cinza (pagamento,
     * observações): mesmo estilo do h2.sec do template. */
    titleBar: function (x, yTop, w, text) {
      this.setGray(1);
      this.sg(0.89);
      this.rect(x, yTop, w, 20, true, true);
      this.sg(0);
      this.setGray(0.05);
      this.text(text, x + 10, yTop + 13.5, true, 10.5);
      this.setGray(0);
    },
    /* Tabela com células de várias linhas (quebra por hvWrap), cabeçalho
     * cinza claro e linhas alternadas. opts: { size, right: [colunas
     * alinhadas à direita], boldFirst: negrito na 1ª coluna }. */
    wrapTable: function (headers, rows, colW, opts) {
      opts = opts || {};
      var size = opts.size || 9.5, lh = size * 1.5, pad = 5, headH = 19;
      var b0 = !!opts.boldFirst;
      var x0 = HV_PDF_MARGIN;
      var hs = rows.map(function (r) {
        var n = 1;
        for (var c = 0; c < r.length; c++) {
          var ls = hvWrap(r[c], b0 && c === 0, size, colW[c] - 12).length;
          if (ls > n) n = ls;
        }
        return n * lh + pad * 2;
      });
      var totalH = headH + hs.reduce(function (a, b) { return a + b; }, 0);
      this.ensureSpace(totalH + 8);
      var y = this.y;
      this.setGray(0.957);
      this.rect(x0, y, HV_PDF_CONTENT_W, headH, true, false);
      this.setGray(0.05);
      var cx = x0;
      for (var c = 0; c < headers.length; c++) {
        var hr = opts.right && opts.right.indexOf(c) !== -1;
        var tw = hvTextWidth(headers[c], true, size);
        this.text(headers[c], hr ? cx + colW[c] - 6 - tw : cx + 6, y + 13.5, true, size);
        cx += colW[c];
      }
      this.setGray(0);
      this.sg(0.05);
      this.hline(x0, x0 + HV_PDF_CONTENT_W, y + headH, 1.2);
      this.sg(0);
      y += headH;
      for (var r = 0; r < rows.length; r++) {
        if (r % 2 === 1) {
          this.setGray(0.98);
          this.rect(x0, y, HV_PDF_CONTENT_W, hs[r], true, false);
          this.setGray(0);
        }
        cx = x0;
        for (var cc = 0; cc < rows[r].length; cc++) {
          var bold = b0 && cc === 0;
          var lines = hvWrap(rows[r][cc], bold, size, colW[cc] - 12);
          var rr = opts.right && opts.right.indexOf(cc) !== -1;
          for (var li = 0; li < lines.length; li++) {
            var w2 = hvTextWidth(lines[li], bold, size);
            this.text(lines[li], rr ? cx + colW[cc] - 6 - w2 : cx + 6, y + pad + 9.5 + li * lh, bold, size);
          }
          cx += colW[cc];
        }
        y += hs[r];
      }
      this.sg(0.89);
      this.op('0.5 w\n');
      this.rect(x0, this.y, HV_PDF_CONTENT_W, totalH, false, true);
      cx = x0;
      for (var k = 0; k < colW.length - 1; k++) {
        cx += colW[k];
        var yy = HV_PDF_PAGE_H - this.y;
        this.op(cx.toFixed(2) + ' ' + yy.toFixed(2) + ' m ' + cx.toFixed(2) + ' ' +
          (yy - totalH).toFixed(2) + ' l S\n');
      }
      this.sg(0);
      this.y = y + 10;
    },
    /* Registra um JPEG (bytes) e devolve o índice (1-based -> /ImN).
     * As dimensões vêm de hvJpegSize; devolve 0 se não for JPEG válido. */
    image: function (bytes, w, h) {
      if (!bytes || !w || !h) return 0;
      this.images.push({ bytes: bytes, w: w, h: h });
      return this.images.length;
    },
    /* Desenha o JPEG registrado em idx na posição (x, yTop), com w×h pt. */
    drawImage: function (idx, x, yTop, w, h) {
      if (!idx || idx > this.images.length) return;
      var y = HV_PDF_PAGE_H - (yTop + h);
      this.op('q ' + w.toFixed(2) + ' 0 0 ' + h.toFixed(2) + ' ' + x.toFixed(2) + ' ' +
        y.toFixed(2) + ' cm /Im' + idx + ' Do Q\n');
    }
  };
}

/* Faixa de cabeçalho azul-marinho (tema Hyperview): logo à esquerda,
 * dados da empresa à direita, régua ciano abaixo. Usada na 1ª página
 * do contrato e no Anexo I. Deixa doc.y logo abaixo da faixa. */
function hvHeaderBand(doc, m, top) {
  var bandTop = (top === undefined ? 24 : top), bandH = 64;
  doc.setFill(HV_NAVY[0], HV_NAVY[1], HV_NAVY[2]);
  doc.rect(0, bandTop, HV_PDF_PAGE_W, bandH, true, false);
  doc.setGray(1);
  doc.text('HYPERVIEW', HV_PDF_MARGIN, bandTop + 28, true, 22);
  doc.text('HOLOGRAMAS PARA EVENTOS', HV_PDF_MARGIN, bandTop + 46, false, 7.5);
  var r1 = m.company.name, r2 = 'CNPJ ' + m.company.cnpj + '  ·  Tel. ' + m.company.phone,
      r3 = 'E-mail ' + m.company.email + '  ·  ' + m.company.site;
  var xR = HV_PDF_PAGE_W - HV_PDF_MARGIN_R;
  doc.text(r1, xR - hvTextWidth(r1, true, 8.5), bandTop + 22, true, 8.5);
  doc.text(r2, xR - hvTextWidth(r2, false, 8), bandTop + 37, false, 8);
  doc.text(r3, xR - hvTextWidth(r3, false, 8), bandTop + 52, false, 8);
  doc.setGray(0);
  doc.setFill(HV_CYAN[0], HV_CYAN[1], HV_CYAN[2]);
  doc.rect(0, bandTop + bandH, HV_PDF_PAGE_W, 2.5, true, false);
  doc.setGray(0);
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
  doc.setGray(0);
  var tx = x0 + barW + pad;
  doc.setFill(HV_CYAN_DK[0], HV_CYAN_DK[1], HV_CYAN_DK[2]);
  doc.text(label, tx, yTop + pad + 8, true, 8.5);
  doc.setGray(0);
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
  doc.setGray(0);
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
      doc.setGray(0);
      doc.text(val, cx, yTop + 24, false, 10);
    }
    if (r < cells.length - 1) {
      doc.setStroke(0.85, 0.87, 0.90);
      doc.hline(x0, x0 + HV_PDF_CONTENT_W, yTop + rowH, 0.5);
      doc.sg(0);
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
    'responsabilidade da LOCATÁRIA, que deverá providenciá-las e instalá-las antes ' +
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
    var res = '<< /Font << /F1 3 0 R /F2 4 0 R >>';
    if (doc.images.length) {
      var xo = [];
      for (var xi = 0; xi < doc.images.length; xi++)
        xo.push('/Im' + (xi + 1) + ' ' + (5 + doc.pages.length * 2 + xi) + ' 0 R');
      res += ' /XObject << ' + xo.join(' ') + ' >>';
    }
    objects.push('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ' + HV_PDF_PAGE_W + ' ' +
      HV_PDF_PAGE_H + '] /Resources ' + res + ' >> /Contents ' +
      (6 + j * 2) + ' 0 R >>');
    objects.push(stream);
  }
  /* Imagens JPEG registradas (XObject DCTDecode, sem re-encodar). */
  for (var im = 0; im < doc.images.length; im++) {
    var img = doc.images[im];
    var dict = '<< /Type /XObject /Subtype /Image /Width ' + img.w + ' /Height ' + img.h +
      ' /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ' + img.bytes.length + ' >>';
    objects.push({ bin: img.bytes, dict: dict });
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
    var o = objects[k];
    if (o && o.bin) {
      pushStr((k + 1) + ' 0 obj\n' + o.dict + '\nstream\n');
      chunks.push(o.bin);
      pos += o.bin.length;
      pushStr('\nendstream\nendobj\n');
    } else {
      pushStr((k + 1) + ' 0 obj\n' + o + '\nendobj\n');
    }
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
/* Proposta comercial no template aprovado (artefato template-proposta-crm-2,
 * 3 páginas): cabeçalho clean, card do cliente, projeto, itens + resumo,
 * pagamento 50/50, anexo com a imagem do desenho técnico (KV) ou o
 * desenho vetorial (fallback). Expõe
 * generateProposalPDF(proposal, client, settings, techImg?) -> Uint8Array;
 * techImg são os bytes do JPEG do KV (null = fallback). */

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
  m.contactPerson = hvPick(proposal, 'contact_person', 'contactPerson') ||
    (m.client.signerName && m.client.signerName !== '—' ? m.client.signerName : '') || '—';
  var vu = hvParseDate(hvPick(proposal, 'valid_until', 'validUntil'));
  m.validUntil = vu ? hvFmtDate(vu) : null;
  return m;
}

/* Dimensões de um JPEG (bytes) pelo marcador SOF (baseline ou
 * progressivo). Devolve { w, h } ou null quando não for JPEG válido. */
function hvJpegSize(b) {
  var i = 2, mk, len;
  if (!b || b.length < 4 || b[0] !== 255 || b[1] !== 216) return null;
  while (i + 9 < b.length) {
    if (b[i] !== 255) { i++; continue; }
    mk = b[i + 1];
    if (mk === 216 || mk === 1 || (mk >= 208 && mk <= 215)) { i += 2; continue; }
    if (mk === 218) return null;
    len = (b[i + 2] << 8) | b[i + 3];
    if (mk >= 192 && mk <= 207 && mk !== 196 && mk !== 200 && mk !== 204)
      return { w: (b[i + 7] << 8) | b[i + 8], h: (b[i + 5] << 8) | b[i + 6] };
    if (len < 2) return null;
    i += 2 + len;
  }
  return null;
}

/* Proposta comercial no template aprovado (08/12/2026, 3 páginas):
 * pág. 1 com cabeçalho clean (sem caixas), card do cliente, projeto,
 * itens + resumo, pagamento 50/50 e validade; págs. 2-3 com o anexo
 * (desenho técnico — imagem do KV ou desenho vetorial — + lista de
 * especificações). Sem dados bancários, sem stablecoins, sem texto
 * justificado (tudo à esquerda). */
function hvRenderProposal(doc, m) {
  var X = HV_PDF_MARGIN, W = HV_PDF_CONTENT_W, R = X + W;
  function right(str, yTop, bold, size, edge) {
    doc.text(str, (edge || R) - hvTextWidth(str, bold, size), yTop, bold, size);
  }
  /* --- cabeçalho clean: dados fixos da Hyperview, sem caixas --- */
  doc.text('hyperview', X, doc.y + 16, true, 19);
  doc.setGray(0.42);
  doc.text('MARKETING E EVENTOS', X, doc.y + 27, true, 8);
  doc.setGray(0);
  right('PROPOSTA COMERCIAL', doc.y + 12, true, 11);
  right('CÓDIGO ' + m.propCode + '  ·  DATA ' + hvFmtDate(m.emission), doc.y + 24, false, 9);
  doc.y += 34;
  doc.sg(0.05);
  doc.hline(X, R, doc.y, 2);
  doc.sg(0);
  doc.y += 8;
  doc.richLine([{ t: m.company.name.toUpperCase(), bold: true },
    { t: '  ·  CNPJ ' + m.company.cnpj }], X, doc.y + 9, 8.8);
  right(m.company.email, doc.y + 9, false, 8.8);
  doc.y += 13;
  doc.setGray(0.42);
  doc.text('Telefone: ' + m.company.phone, X, doc.y + 9, false, 8.8);
  right(m.company.site, doc.y + 9, false, 8.8);
  doc.setGray(0);
  doc.y += 21;
  /* --- card do cliente (o único card; cresce com o conteúdo) --- */
  var pad = 10, gap = 8, cw2 = (W - pad * 2 - gap) / 2;
  var nameL = hvWrap(m.client.name.toUpperCase(), true, 11.5, W - pad * 2 - 22);
  var cnpjL = hvWrap(m.client.doc || '—', false, 10, cw2 - 22);
  var ctL = hvWrap(m.contactPerson || '—', false, 10, cw2 - 22);
  var nameH = 23 + nameL.length * 17 + 7;
  var rowH = 23 + Math.max(cnpjL.length, ctL.length) * 15 + 7;
  var cardH = 9 + 14 + 7 + nameH + gap + rowH + 10;
  doc.ensureSpace(cardH + 8);
  var cy = doc.y;
  doc.setGray(0.957);
  doc.setStroke(0.831, 0.831, 0.847);
  doc.rect(X, cy, W, cardH, true, true);
  doc.sg(0);
  doc.setGray(0.05);
  doc.text('CLIENTE', X + pad + 2, cy + 19, true, 10);
  doc.setGray(0.42);
  right('DADOS DO CONTRATANTE', cy + 19, true, 8, X + W - pad);
  doc.setGray(0);
  function cell(x, yTop, w, h, label, lines, size, bold) {
    doc.setGray(1);
    doc.sg(0.89);
    doc.rect(x, yTop, w, h, true, true);
    doc.sg(0);
    doc.setGray(0.42);
    doc.text(label, x + 11, yTop + 11, true, 8);
    doc.setGray(0);
    for (var i = 0; i < lines.length; i++)
      doc.text(lines[i], x + 11, yTop + 23 + i * (size * 1.5), bold, size);
  }
  var ny = cy + 9 + 14 + 7;
  cell(X + pad, ny, W - pad * 2, nameH, 'NOME / RAZÃO SOCIAL', nameL, 11.5, true);
  var ry = ny + nameH + gap;
  cell(X + pad, ry, cw2, rowH, 'CNPJ', cnpjL, 10, false);
  cell(X + pad + cw2 + gap, ry, cw2, rowH, 'A/C — CONTATO', ctL, 10, false);
  doc.y = cy + cardH + 8;
  /* --- SOBRE O PROJETO (largura total; Local e Período no rodapé) --- */
  doc.secTitle('SOBRE O PROJETO');
  var descL = hvWrap(m.eventDesc || '', false, 10.5, W - 36);
  var descN = Math.max(2, descL.length);
  var locL = hvWrap(m.venue || '—', false, 10, W - 36 - hvTextWidth('Local: ', true, 10) - 4);
  var perStr = hvFmtDate(m.startDate) + ' a ' + hvFmtDate(m.endDate) + ' — ' + m.days + ' diárias';
  var perL = hvWrap(perStr, false, 10, W - 36 - hvTextWidth('Período: ', true, 10) - 4);
  var boxH = 10 + descN * 15.75 + 8 + 1 + 7 + (locL.length + perL.length) * 15 + 8;
  doc.ensureSpace(boxH + 8);
  var by = doc.y;
  doc.setGray(0.98);
  doc.sg(0.89);
  doc.rect(X, by, W, boxH, true, true);
  doc.sg(0);
  doc.setGray(0);
  var dy = by + 10;
  for (var di = 0; di < descL.length; di++)
    doc.text(descL[di], X + 18, dy + 12 + di * 15.75, false, 10.5);
  var my = by + 10 + descN * 15.75 + 8;
  doc.sg(0.89);
  doc.hline(X + 18, R - 18, my, 0.5);
  doc.sg(0);
  var ly = my + 7;
  function lv(label, lines, size) {
    doc.text(label, X + 18, ly + 10, true, size);
    var lw = hvTextWidth(label, true, size);
    for (var i = 0; i < lines.length; i++)
      doc.text(lines[i], X + 18 + lw + 4, ly + 10 + i * 15, false, size);
    ly += lines.length * 15;
  }
  lv('Local: ', locL, 10);
  lv('Período: ', perL, 10);
  doc.y = by + boxH + 10;
  /* --- DETALHES DO INVESTIMENTO --- */
  doc.secTitle('DETALHES DO INVESTIMENTO');
  if (m.items.length) {
    var irows = m.items.map(function (it) {
      return [it.name, String(it.qty), hvFmtBRL(it.daily), hvFmtBRL(it.total)];
    });
    doc.wrapTable(['Descrição do Item', 'Qtd.', 'Valor Unit. (diária)', 'Subtotal (diária)'],
      irows, [190, 36, 113.77, 113.77], { right: [1, 2, 3] });
  } else {
    doc.para('Conforme descrição do evento.', 10.5, false, { gapAfter: 6 });
  }
  /* --- resumo (bloco à direita) --- */
  var sx = X + W * 0.08, sw = W * 0.92;
  function srow(label, value, opt) {
    opt = opt || {};
    if (opt.total) {
      doc.setGray(0.957);
      doc.rect(sx, doc.y, sw, 26, true, false);
      doc.sg(0.05);
      doc.hline(sx, sx + sw, doc.y, 1.5);
      doc.sg(0);
      doc.setGray(0);
      doc.text(label, sx + 10, doc.y + 17, true, 12);
      doc.text(value, sx + sw - 10 - hvTextWidth(value, true, 12), doc.y + 17, true, 12);
      doc.y += 26 + 6;
    } else {
      doc.text(label, sx + 10, doc.y + 11, false, 10);
      if (opt.green) doc.setFill(0.082, 0.502, 0.239);
      doc.text(value, sx + sw - 10 - hvTextWidth(value, false, 10), doc.y + 11, false, 10);
      if (opt.green) doc.setGray(0);
      doc.y += 16;
    }
  }
  srow('Subtotal Itens (' + m.days + ' diárias)', hvFmtBRL(m.dailySubtotal));
  if (m.displacement) srow('Deslocamento técnico', hvFmtBRL(m.displacement));
  if (m.production) srow('Produção', hvFmtBRL(m.production));
  if (m.discount) srow('Desconto', '- ' + hvFmtBRL(m.discount), { green: true });
  srow('VALOR TOTAL', hvFmtBRL(m.total), { total: true });
  /* --- CONDIÇÕES DE PAGAMENTO (texto padrão fixo; sem banco) --- */
  var payTxt = 'Pagamento: 50% do valor total (' + hvFmtBRL(m.parcel1) +
    ') a título de sinal para reserva da data, e os 50% restantes (' + hvFmtBRL(m.parcel2) +
    ') até o dia anterior à montagem do evento (' + hvFmtDate(m.secondDue) + ').';
  var payL = hvWrap(payTxt, false, 10.5, W - 36);
  var payH = 10 + 20 + 6 + payL.length * 15.75 + 6 + 16 + 10;
  doc.ensureSpace(payH + 8);
  var py = doc.y;
  doc.setGray(0.957);
  doc.sg(0.89);
  doc.rect(X, py, W, payH, true, true);
  doc.sg(0);
  doc.titleBar(X + 18, py + 10, W - 36, 'CONDIÇÕES DE PAGAMENTO');
  var pyy = py + 10 + 20 + 6;
  for (var pi = 0; pi < payL.length; pi++)
    doc.text(payL[pi], X + 18, pyy + 12 + pi * 15.75, false, 10.5);
  pyy += payL.length * 15.75 + 6;
  doc.richLine([{ t: 'Formas de pagamento: ', bold: true },
    { t: 'PIX, fatura de locação ou cartão de crédito.' }], X + 18, pyy + 12, 10);
  doc.y = py + payH + 9;
  /* --- observação (unifilas por conta do contratante) --- */
  doc.para('Observação: as unifilas de isolamento do equipamento são por conta do contratante (cliente), que as fornece e instala — a Hyperview não fornece unifilas.', 9.5, false, { gapAfter: 4 });
  /* --- validade (rodapé da pág. 1) --- */
  var ty = HV_PDF_PAGE_H - HV_PDF_BOTTOM - 32;
  if (doc.y < ty - 12) doc.y = ty - 12;
  if (m.validUntil) {
    doc.richLine([{ t: 'Esta proposta é válida até ' }, { t: m.validUntil, bold: true },
      { t: '.' }], X, doc.y + 10, 9.5);
  } else if (m.validDays !== null) {
    doc.text('Esta proposta é válida por ' + m.validDays + ' dias a partir da emissão.', X, doc.y + 10, false, 9.5);
  } else {
    doc.text('Validade: a combinar com a Hyperview.', X, doc.y + 10, false, 9.5);
  }
  doc.y += 14;
  doc.setGray(0.42);
  doc.text(m.company.email + ' | ' + m.company.phone, X, doc.y + 10, false, 9.5);
  doc.setGray(0);
  doc.y += 14;
  hvProposalTechAnnex(doc, m);
}

/* Anexo da proposta: vista frontal do projetor HyperTalk com cotas e
 * especificações (layout aprovado em 08/12/2026). Desenho em primitivas
 * PDF a partir das cotas do template aprovado; cabe em uma página.
 * Retorna a altura ocupada pelo desenho, em pontos. */
function hvDrawHypertalkFront(doc, x0, yTop, w) {
  var s = w / 760, H = HV_PDF_PAGE_H;
  var NAV = HV_NAVY, MID = [0.24, 0.31, 0.41], CYA = HV_CYAN, GRY = HV_GRAY;
  var LGT = [0.86, 0.89, 0.94], BLK = [0.07, 0.07, 0.07];
  function X(x) { return x0 + x * s; }
  function Y(y) { return H - (yTop + y * s); }
  function f(n) { return n.toFixed(2); }
  function line(x1, y1, x2, y2) {
    doc.op(f(X(x1)) + ' ' + f(Y(y1)) + ' m ' + f(X(x2)) + ' ' + f(Y(y2)) + ' l S\n');
  }
  function rect(x, y, rw, rh, mode) {
    doc.op(f(X(x)) + ' ' + f(Y(y + rh)) + ' ' + f(rw * s) + ' ' + f(rh * s) + ' re ' + mode + '\n');
  }
  function circle(cx, cy, r, mode) {
    var k = 0.5523 * r, x = X(cx), y = Y(cy), rr = r * s, kk = k * s;
    doc.op(f(x + rr) + ' ' + f(y) + ' m ' +
      f(x + rr) + ' ' + f(y + kk) + ' ' + f(x + kk) + ' ' + f(y + rr) + ' ' + f(x) + ' ' + f(y + rr) + ' c ' +
      f(x - kk) + ' ' + f(y + rr) + ' ' + f(x - rr) + ' ' + f(y + kk) + ' ' + f(x - rr) + ' ' + f(y) + ' c ' +
      f(x - rr) + ' ' + f(y - kk) + ' ' + f(x - kk) + ' ' + f(y - rr) + ' ' + f(x) + ' ' + f(y - rr) + ' c ' +
      f(x + kk) + ' ' + f(y - rr) + ' ' + f(x + rr) + ' ' + f(y - kk) + ' ' + f(x + rr) + ' ' + f(y) + ' c ' + mode + '\n');
  }
  function arrow(x1, y1, x2, y2) {
    line(x1, y1, x2, y2);
    var dx = x2 - x1, dy = y2 - y1, L = Math.sqrt(dx * dx + dy * dy);
    var ux = dx / L, uy = dy / L, a = 9, b = 3.5;
    [[x1, y1, 1], [x2, y2, -1]].forEach(function (t) {
      var bx = t[0] + t[2] * ux * a, by = t[1] + t[2] * uy * a;
      doc.op(f(X(t[0])) + ' ' + f(Y(t[1])) + ' m ' +
        f(X(bx - uy * b)) + ' ' + f(Y(by + ux * b)) + ' l ' +
        f(X(bx + uy * b)) + ' ' + f(Y(by - ux * b)) + ' l h f\n');
    });
  }
  function vlabel(str, cx, cy, color) {
    var size = 8.5, tw = hvTextWidth(str, true, size);
    doc.setFill(color[0], color[1], color[2]);
    doc.op('BT /F2 ' + size + ' Tf 0 1 -1 0 ' + f(X(cx)) + ' ' + f(Y(cy) - tw / 2) +
      ' Tm ' + hvPdfLiteral(hvWinAnsiBytes(str)) + ' Tj ET\n');
    doc.setGray(0);
  }
  function hlabel(str, cx, y, bold, size, color) {
    var tw = hvTextWidth(str, bold, size);
    doc.setFill(color[0], color[1], color[2]);
    doc.text(str, X(cx) - tw / 2, yTop + y * s, bold, size);
    doc.setGray(0);
  }
  /* cota superior: largura do ventilador */
  doc.setStroke(MID[0], MID[1], MID[2]); doc.setFill(MID[0], MID[1], MID[2]);
  doc.op('1.6 w\n'); arrow(312, 18, 448, 18);
  hlabel('VENTILADOR Ø 100 cm (cada)', 380, 12, true, 8.5, NAV);
  /* área do projetor + coluna da estrutura */
  doc.setStroke(CYA[0], CYA[1], CYA[2]); doc.op('[7 5] 0 d 2 w\n');
  rect(326, 34, 108, 240, 'S'); doc.op('[] 0 d\n');
  doc.setFill(NAV[0], NAV[1], NAV[2]); rect(374, 96, 12, 194, 'f');
  /* ventiladores: círculos, pás em X/cruz e cubos */
  doc.setGray(1); doc.setStroke(NAV[0], NAV[1], NAV[2]); doc.op('2.6 w\n');
  circle(380, 102, 68, 'B'); circle(380, 207, 68, 'B');
  doc.op('2.2 w\n');
  [102, 207].forEach(function (cy) {
    line(336, cy - 44, 424, cy + 44); line(424, cy - 44, 336, cy + 44);
    line(380, cy - 64, 380, cy + 64); line(316, cy, 444, cy);
  });
  doc.setFill(NAV[0], NAV[1], NAV[2]);
  circle(380, 102, 7, 'f'); circle(380, 207, 7, 'f');
  rect(340, 282, 80, 8, 'f');
  /* unifilas laterais + barra de ligação + piso */
  doc.setFill(LGT[0], LGT[1], LGT[2]); doc.setStroke(NAV[0], NAV[1], NAV[2]); doc.op('2 w\n');
  rect(172, 155, 11, 135, 'B'); rect(577, 155, 11, 135, 'B');
  circle(178, 149, 9, 'B'); circle(583, 149, 9, 'B');
  doc.setFill(NAV[0], NAV[1], NAV[2]);
  rect(160, 284, 36, 6, 'f'); rect(565, 284, 36, 6, 'f');
  doc.setFill(BLK[0], BLK[1], BLK[2]); rect(183, 162, 394, 9, 'f');
  doc.setStroke(NAV[0], NAV[1], NAV[2]); doc.op('3 w\n'); line(30, 290, 730, 290);
  doc.setFill(GRY[0], GRY[1], GRY[2]);
  doc.text('Piso / chão', X(30), yTop + 310 * s, false, 8);
  doc.setGray(0);
  /* cotas verticais */
  doc.setStroke(MID[0], MID[1], MID[2]); doc.setFill(MID[0], MID[1], MID[2]); doc.op('1.6 w\n');
  arrow(96, 96, 96, 290); arrow(140, 155, 140, 290);
  vlabel('144 cm — estrutura', 84, 193, MID);
  vlabel('100 cm — fita', 128, 222, MID);
  doc.setStroke(CYA[0], CYA[1], CYA[2]); doc.setFill(CYA[0], CYA[1], CYA[2]); doc.op('1.6 w\n');
  arrow(648, 34, 648, 274);
  vlabel('178 cm - projeção útil', 634, 154, CYA);
  doc.setStroke(NAV[0], NAV[1], NAV[2]); doc.setFill(NAV[0], NAV[1], NAV[2]); doc.op('1.6 w\n');
  arrow(706, 34, 706, 290);
  vlabel('190 cm - topo da imagem', 692, 162, NAV);
  /* chamadas */
  doc.setFill(CYA[0], CYA[1], CYA[2]);
  doc.text('Projeção útil:', X(470), yTop + 52 * s, true, 8);
  doc.setFill(GRY[0], GRY[1], GRY[2]);
  doc.text('80 cm de largura', X(470), yTop + 72 * s, false, 8);
  doc.setStroke(CYA[0], CYA[1], CYA[2]); doc.op('1.6 w\n'); line(468, 60, 436, 60);
  doc.setFill(NAV[0], NAV[1], NAV[2]);
  doc.text('Base em cruz', X(470), yTop + 252 * s, true, 8);
  doc.setFill(GRY[0], GRY[1], GRY[2]);
  doc.text('60 x 60 cm', X(470), yTop + 272 * s, false, 8);
  doc.setStroke(NAV[0], NAV[1], NAV[2]); doc.op('1.6 w\n'); line(468, 262, 422, 284);
  doc.setFill(NAV[0], NAV[1], NAV[2]);
  doc.text('Fita retrátil a', X(196), yTop + 208 * s, true, 8);
  doc.setFill(GRY[0], GRY[1], GRY[2]);
  doc.text('aprox. 100 cm', X(196), yTop + 226 * s, false, 8);
  doc.text('do chão', X(196), yTop + 244 * s, false, 8);
  doc.setStroke(NAV[0], NAV[1], NAV[2]); doc.op('1.6 w\n'); line(246, 174, 246, 194);
  doc.setGray(0); doc.sg(0); doc.op('1 w\n');
  return 332 * s;
}

/* Anexo da proposta (2 páginas): pág. 2 com a imagem oficial do desenho
 * técnico (KV) ou o desenho vetorial (fallback); pág. 3 com a lista
 * única de especificações Item | Descrição + observações. */
function hvProposalTechAnnex(doc, m) {
  doc.newPage();
  doc.secTitle('ANEXO — DESENHO TÉCNICO DE INSTALAÇÃO DO HYPERTALK');
  var sz = m.techImg ? hvJpegSize(m.techImg) : null;
  if (sz) {
    var idx = doc.image(m.techImg, sz.w, sz.h);
    var iw = HV_PDF_CONTENT_W, ih = iw * sz.h / sz.w;
    var maxH = HV_PDF_PAGE_H - doc.y - HV_PDF_BOTTOM - 30;
    if (ih > maxH) { ih = maxH; iw = ih * sz.w / sz.h; }
    doc.drawImage(idx, HV_PDF_MARGIN + (HV_PDF_CONTENT_W - iw) / 2, doc.y + 4, iw, ih);
    doc.y += ih + 10;
    doc.centered('Desenho técnico de montagem — Hypertalk (2 ventiladores, Ø 100 cm).', false, 8.5, HV_GRAY);
  } else {
    doc.subheading('A. VISTA FRONTAL — ELEVAÇÃO E COTAS');
    var y0 = doc.y;
    var h = hvDrawHypertalkFront(doc, HV_PDF_MARGIN, y0, HV_PDF_CONTENT_W);
    doc.y = y0 + h + 4;
    doc.para('2 ventiladores de Ø 100 cm entrelaçados formam a projeção útil de 80 x 178 cm. Estrutura de alumínio com 144 cm; topo da imagem a 190 cm do piso.', 10, false, { gapAfter: 6, indent: HV_INDENT, justify: true });
  }
  doc.newPage();
  doc.secTitle('ESPECIFICAÇÕES TÉCNICAS — HYPERTALK');
  doc.wrapTable(['Item', 'Descrição'], [
    ['Quantidade', '2 ventiladores holográficos'],
    ['Diâmetro do ventilador', 'Ø 100 cm'],
    ['Hélice', '4 hastes com LEDs'],
    ['Área útil de projeção', '179 cm (altura) × 80 cm (largura)'],
    ['Suporte', 'Alumínio, 140 cm de altura'],
    ['Base', 'Em cruz, 60 cm × 60 cm, nivelada e estável'],
    ['Área livre (padrão)', '6 unifilas formando um hexágono; Ø interno ~160 cm e Ø externo ~185 cm'],
    ['Com parede ao fundo', '4 unifilas (frontal e laterais); largura da área de isolamento ~160 cm'],
    ['Consumo do projetor', '200W — 127V ou 220V (bivolt)'],
    ['Alimentação elétrica', 'Tomada a no máximo 1 metro do centro do projetor'],
    ['Isolamento', 'Unifilas por conta do contratante (cliente) — a Hyperview não fornece as unifilas']
  ], [150, HV_PDF_CONTENT_W - 150], { boldFirst: true });
  var obs = [
    'As unifilas são fornecidas e instaladas pelo contratante (cliente) — a Hyperview não fornece as unifilas. Utilize 6 unifilas para instalação em área livre (formato hexagonal).',
    'Utilize 4 unifilas quando houver parede no fundo, também por conta do contratante.',
    'O projetor consome 200W e deve ser ligado em tomada de 127V ou 220V (bivolt).',
    'Mantenha a tomada de alimentação a no máximo 1 metro do centro do projetor.',
    'Respeite a área útil de projeção de 179 cm (altura) × 80 cm (largura).',
    'A base em cruz deve estar nivelada e estável.',
    'O suporte possui 140 cm de altura.',
    'Recomenda-se sinalização de segurança da área de isolamento, conforme as normas do local do evento.'
  ];
  var ol = obs.map(function (t) { return hvWrap('•  ' + t, false, 10, HV_PDF_CONTENT_W - 36); });
  var oh = 10 + 20 + 6 + ol.reduce(function (a, l) { return a + l.length * 15 + 2.5; }, 0) + 10;
  doc.ensureSpace(oh + 8);
  var oy = doc.y;
  doc.setGray(0.957);
  doc.sg(0.89);
  doc.rect(HV_PDF_MARGIN, oy, HV_PDF_CONTENT_W, oh, true, true);
  doc.sg(0);
  doc.titleBar(HV_PDF_MARGIN + 18, oy + 10, HV_PDF_CONTENT_W - 36, 'OBSERVAÇÕES IMPORTANTES');
  var by2 = oy + 10 + 20 + 6;
  for (var oi = 0; oi < ol.length; oi++) {
    for (var oj = 0; oj < ol[oi].length; oj++)
      doc.text(ol[oi][oj], HV_PDF_MARGIN + 18, by2 + 12 + oj * 15, false, 10);
    by2 += ol[oi].length * 15 + 2.5;
  }
  doc.y = oy + oh + 10;
}

function generateProposalPDF(proposal, client, settings, techImg) {
  var m = hvBuildProposalModel(proposal, client, settings);
  m.techImg = techImg || null;
  var doc = hvNewPdfDoc();
  doc.topMargin = 51.02; /* 18 mm — template aprovado (o contrato mantém 3 cm ABNT) */
  doc.newPage();
  /* Cabeçalho corrido das páginas 2+: barra cinza com a empresa à
   * esquerda e o código à direita (nunca repetir "PROPOSTA COMERCIAL"). */
  doc.headerFn = function () {
    doc.setGray(0.957);
    doc.sg(0.89);
    doc.rect(HV_PDF_MARGIN, doc.y, HV_PDF_CONTENT_W, 20, true, true);
    doc.sg(0);
    doc.setGray(0.26);
    doc.text('Hyperview Marketing e Eventos', HV_PDF_MARGIN + 10, doc.y + 13.5, true, 9);
    doc.text(m.propCode, HV_PDF_MARGIN + HV_PDF_CONTENT_W - 10 -
      hvTextWidth(m.propCode, false, 9), doc.y + 13.5, false, 9);
    doc.setGray(0);
    doc.y += 28;
  };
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
  '<p class="bp"><strong>6.1.</strong> O isolamento e a proteção do projetor por meio de unifilas são de responsabilidade da LOCATÁRIA.</p>' +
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
