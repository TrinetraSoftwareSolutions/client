/* Trinetra Investigation Tools — Financial Trail, Statement, NCCRP Graph, PhonePe & TSDP Pure Logic */
var TRN_FINANCE = (function () {
  'use strict';

  function cleanStr(v) {
    return String(v == null ? '' : v).trim();
  }

  function parseAmount(v) {
    var s = cleanStr(v).replace(/,/g, '').replace(/₹|INR|Rs\.?/gi, '').trim();
    if (!s || s === '-' || s === '--') return 0;
    var neg = false;
    if (/^\(.*\)$/.test(s) || /DR$/i.test(s) || s.charAt(0) === '-') neg = true;
    s = s.replace(/[^0-9.]/g, '');
    var n = parseFloat(s);
    if (!isFinite(n)) return 0;
    return neg ? -Math.abs(n) : n;
  }

  function findHeader(headers, patterns) {
    var norm = headers.map(function (h) { return h.toLowerCase().replace(/[^a-z0-9]/g, ''); });
    for (var p = 0; p < patterns.length; p++) {
      for (var i = 0; i < norm.length; i++) {
        if (patterns[p].test(norm[i])) return headers[i];
      }
    }
    return '';
  }

  function extractIdentifiers(text) {
    var s = String(text || '');
    var upis = [], ifscs = [], utrs = [], phones = [], amounts = [], accounts = [];
    var seen = { u: {}, i: {}, r: {}, p: {}, a: {}, ac: {} };
    var m;

    var reUpi = /\b([a-zA-Z0-9._\-]{2,}@[a-zA-Z][a-zA-Z0-9]{1,20})\b/g;
    while ((m = reUpi.exec(s)) !== null) {
      var u = m[1].toLowerCase();
      if (!seen.u[u]) { seen.u[u] = true; upis.push(u); }
      var lp = u.split('@')[0].replace(/\D/g, '');
      if (/^[6-9]\d{9}$/.test(lp) && !seen.p[lp]) { seen.p[lp] = true; phones.push(lp); }
    }

    var reIfsc = /\b([A-Z]{4}0[A-Z0-9]{6})\b/gi;
    while ((m = reIfsc.exec(s)) !== null) {
      var code = m[1].toUpperCase();
      if (!seen.i[code]) { seen.i[code] = true; ifscs.push(code); }
    }

    var reUtr = /\b(?:UTR|RRN|Ref(?:\s*No)?|UPI(?:\s*Ref)?|Txn(?:\s*ID)?)\s*[:#\-]?\s*([A-Z0-9]{10,22})\b/gi;
    while ((m = reUtr.exec(s)) !== null) {
      var r = m[1].toUpperCase();
      if (!seen.r[r]) { seen.r[r] = true; utrs.push(r); }
    }
    var re12 = /\b(\d{12})\b/g;
    while ((m = re12.exec(s)) !== null) {
      if (!seen.r[m[1]]) { seen.r[m[1]] = true; utrs.push(m[1]); }
    }

    var rePh = /(?:\+91[\s\-]?)?\b([6-9]\d{9})\b/g;
    while ((m = rePh.exec(s)) !== null) {
      if (!seen.p[m[1]]) { seen.p[m[1]] = true; phones.push(m[1]); }
    }

    var reAmt = /(?:₹|INR|Rs\.?)\s*([0-9][0-9,]*(?:\.\d{1,2})?)/gi;
    while ((m = reAmt.exec(s)) !== null) {
      if (!seen.a[m[1]]) { seen.a[m[1]] = true; amounts.push(m[1]); }
    }

    var reAc = /\b(?:A\/c|Acct|Account)\s*(?:No\.?)?\s*[:#\-]?\s*([X*\d]{6,18})\b/gi;
    while ((m = reAc.exec(s)) !== null) {
      var ac = m[1].toUpperCase();
      if (!seen.ac[ac]) { seen.ac[ac] = true; accounts.push(ac); }
    }

    return { upis: upis, ifscs: ifscs, utrs: utrs, phones: phones, amounts: amounts, accounts: accounts };
  }

  function extractCounterparty(narr) {
    var s = cleanStr(narr);
    var upiM = /\b([a-zA-Z0-9._\-]{2,}@[a-zA-Z][a-zA-Z0-9]+)\b/.exec(s);
    if (upiM) return upiM[1].toLowerCase();
    var parts = s.split(/[\/|\-]+/).map(function (x) { return x.trim(); }).filter(function (x) { return x.length >= 3 && !/^\d+$/.test(x); });
    for (var i = 0; i < parts.length; i++) {
      if (!/^(UPI|IMPS|NEFT|RTGS|ATM|POS|BY|TO|CR|DR|TRANSFER|PAYMENT)$/i.test(parts[i])) {
        return parts[i].slice(0, 40);
      }
    }
    return s.slice(0, 40) || 'Unknown';
  }

  function monthKey(dateStr) {
    var s = cleanStr(dateStr);
    var m1 = /^(\d{4})-(\d{1,2})-/.exec(s);
    if (m1) return m1[1] + '-' + ('0' + m1[2]).slice(-2);
    var m2 = /^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})/.exec(s);
    if (m2) return m2[3] + '-' + ('0' + m2[2]).slice(-2);
    return 'Unknown';
  }

  function parseBankStatement(text) {
    var tbl = TRN_TELECOM.parseDelimited(text);
    var H = tbl.headers;
    if (!H.length || !tbl.rows.length) {
      return { error: 'No tabular bank statement rows detected.', transactions: [] };
    }

    var colDate = findHeader(H, [/^txndate/, /^valuedate/, /^date$/, /^transdate/]);
    var colNarr = findHeader(H, [/^narration/, /^particulars/, /^description/, /^remarks/, /^details/]);
    var colDebit = findHeader(H, [/^debit/, /^withdrawal/, /^dr$/]);
    var colCredit = findHeader(H, [/^credit/, /^deposit/, /^cr$/]);
    var colAmt = findHeader(H, [/^amount/, /^txnamount/]);
    var colType = findHeader(H, [/^drcr/, /^type$/, /^crdr/]);
    var colBal = findHeader(H, [/^balance/, /^closingbal/, /^bal$/]);
    var colRef = findHeader(H, [/^utr/, /^ref/, /^chq/, /^cheque/]);

    var txns = [];
    var totalDebit = 0;
    var totalCredit = 0;
    var months = {};
    var cpMap = {};
    var channelMap = { UPI: 0, IMPS: 0, NEFT: 0, RTGS: 0, ATM: 0, OTHER: 0 };
    var allIfscs = {}, allUpis = {}, allPhones = {};
    var roundCount = 0;

    tbl.rows.forEach(function (r) {
      var date = cleanStr(colDate ? r[colDate] : '');
      var narr = cleanStr(colNarr ? r[colNarr] : '');
      var ref = cleanStr(colRef ? r[colRef] : '');
      var bal = colBal ? parseAmount(r[colBal]) : null;
      var dr = 0, cr = 0;

      if (colDebit || colCredit) {
        dr = Math.abs(parseAmount(colDebit ? r[colDebit] : 0));
        cr = Math.abs(parseAmount(colCredit ? r[colCredit] : 0));
      } else if (colAmt) {
        var amt = parseAmount(r[colAmt]);
        var typ = cleanStr(colType ? r[colType] : '').toUpperCase();
        if (typ === 'CR' || typ === 'CREDIT' || (!typ && amt > 0)) cr = Math.abs(amt);
        else dr = Math.abs(amt);
      }

      if (!date && !narr && dr === 0 && cr === 0) return;

      totalDebit += dr;
      totalCredit += cr;
      var amtMain = dr || cr;
      if (amtMain >= 10000 && amtMain % 5000 === 0) roundCount++;

      var mk = monthKey(date);
      if (!months[mk]) months[mk] = { month: mk, debit: 0, credit: 0, count: 0 };
      months[mk].debit += dr;
      months[mk].credit += cr;
      months[mk].count++;

      var upNarr = (narr + ' ' + ref).toUpperCase();
      if (/\bUPI\b|@/.test(upNarr)) channelMap.UPI++;
      else if (/\bIMPS\b/.test(upNarr)) channelMap.IMPS++;
      else if (/\bNEFT\b/.test(upNarr)) channelMap.NEFT++;
      else if (/\bRTGS\b/.test(upNarr)) channelMap.RTGS++;
      else if (/\bATM\b|CASH WDL/.test(upNarr)) channelMap.ATM++;
      else channelMap.OTHER++;

      var ids = extractIdentifiers(narr + ' ' + ref);
      ids.ifscs.forEach(function (x) { allIfscs[x] = true; });
      ids.upis.forEach(function (x) { allUpis[x] = true; });
      ids.phones.forEach(function (x) { allPhones[x] = true; });

      var cp = extractCounterparty(narr);
      if (!cpMap[cp]) cpMap[cp] = { name: cp, count: 0, debit: 0, credit: 0 };
      cpMap[cp].count++;
      cpMap[cp].debit += dr;
      cpMap[cp].credit += cr;

      txns.push({ date: date, narration: narr, ref: ref, debit: dr, credit: cr, balance: bal, counterparty: cp });
    });

    var counterparties = Object.keys(cpMap).map(function (k) { return cpMap[k]; })
      .sort(function (a, b) { return (b.debit + b.credit) - (a.debit + a.credit); });
    var monthly = Object.keys(months).sort().map(function (k) { return months[k]; });

    var alerts = [];
    if (totalCredit > 0 && Math.abs(totalDebit - totalCredit) / totalCredit < 0.08 && txns.length >= 6) {
      alerts.push('Rapid pass-through pattern: total debits closely match total credits (' + ((totalDebit / totalCredit) * 100).toFixed(1) + '% outflow).');
    }
    if (roundCount >= 5) {
      alerts.push(roundCount + ' round-figure transactions (>= 10,000 in multiples of 5,000) detected.');
    }

    return {
      transactions: txns,
      summary: {
        txCount: txns.length,
        totalDebit: totalDebit,
        totalCredit: totalCredit,
        netFlow: totalCredit - totalDebit,
        channels: channelMap
      },
      monthly: monthly,
      counterparties: counterparties,
      alerts: alerts,
      extracted: {
        ifscs: Object.keys(allIfscs),
        upis: Object.keys(allUpis),
        phones: Object.keys(allPhones)
      }
    };
  }

  function parseNccrpTrail(text) {
    var tbl = TRN_TELECOM.parseDelimited(text);
    var edges = [];
    var nodeMap = {};
    var totalFlow = 0;

    function addNode(id, layer, bank) {
      var k = cleanStr(id);
      if (!k) return;
      if (!nodeMap[k]) {
        nodeMap[k] = { id: k, layer: layer || 1, bank: bank || '', inAmt: 0, outAmt: 0, txCount: 0 };
      } else if (bank && !nodeMap[k].bank) {
        nodeMap[k].bank = bank;
      }
    }

    if (tbl.headers.length >= 3 && tbl.rows.length) {
      var H = tbl.headers;
      var colLayer = findHeader(H, [/^layer/, /^level/, /^hop/]);
      var colFrom = findHeader(H, [/^fromacct/, /^source/, /^from$/, /^remitter/, /^sender/]);
      var colFromBank = findHeader(H, [/^frombank/, /^sourcebank/, /^remitterbank/]);
      var colTo = findHeader(H, [/^toacct/, /^dest/, /^target/, /^beneficiary/, /^to$/]);
      var colToBank = findHeader(H, [/^tobank/, /^destbank/, /^beneficiarybank/]);
      var colAmt = findHeader(H, [/^amount/, /^amt/, /^disputed/]);
      var colUtr = findHeader(H, [/^utr/, /^ref/, /^txnid/]);

      tbl.rows.forEach(function (r) {
        var from = cleanStr(colFrom ? r[colFrom] : r[H[0]]);
        var to = cleanStr(colTo ? r[colTo] : r[H[1]]);
        var amt = Math.abs(parseAmount(colAmt ? r[colAmt] : r[H[2]]));
        var layer = parseInt(cleanStr(colLayer ? r[colLayer] : '1'), 10) || 1;
        var fb = cleanStr(colFromBank ? r[colFromBank] : '');
        var tb = cleanStr(colToBank ? r[colToBank] : '');
        var utr = cleanStr(colUtr ? r[colUtr] : '');
        if (!from || !to) return;
        addNode(from, layer, fb);
        addNode(to, layer + 1, tb);
        nodeMap[from].outAmt += amt;
        nodeMap[from].txCount++;
        nodeMap[to].inAmt += amt;
        nodeMap[to].txCount++;
        totalFlow += amt;
        edges.push({ from: from, to: to, amount: amt, layer: layer, utr: utr });
      });
    } else {
      // Line fallback: "ACCT_A -> ACCT_B : 50000"
      String(text || '').split(/\r?\n/).forEach(function (line) {
        var m = /^\s*([^->\n]+?)\s*->\s*([^:\n]+?)(?:\s*:\s*([0-9,.]+))?\s*$/.exec(line);
        if (!m) return;
        var from = m[1].trim(), to = m[2].trim(), amt = parseAmount(m[3] || '0');
        addNode(from, 1, '');
        addNode(to, 2, '');
        nodeMap[from].outAmt += amt;
        nodeMap[from].txCount++;
        nodeMap[to].inAmt += amt;
        nodeMap[to].txCount++;
        totalFlow += amt;
        edges.push({ from: from, to: to, amount: amt, layer: 1, utr: '' });
      });
    }

    var nodes = Object.keys(nodeMap).map(function (k) { return nodeMap[k]; });
    var mules = nodes.filter(function (n) { return n.inAmt > 0 && n.outAmt > 0; })
      .sort(function (a, b) { return (b.inAmt + b.outAmt) - (a.inAmt + a.outAmt); });

    return {
      nodes: nodes,
      edges: edges,
      mules: mules,
      totalFlow: totalFlow,
      extracted: extractIdentifiers(text)
    };
  }

  function renderTrailGraphSvg(trail, opts) {
    opts = opts || {};
    var nodes = (trail && trail.nodes) || [];
    var edges = (trail && trail.edges) || [];
    if (!nodes.length) return '<div class="empty">No financial trail nodes parsed.</div>';

    var layers = {};
    var maxLayer = 1;
    nodes.forEach(function (n) {
      var l = n.layer || 1;
      if (l > maxLayer) maxLayer = l;
      if (!layers[l]) layers[l] = [];
      layers[l].push(n);
    });

    var w = opts.width || Math.max(760, maxLayer * 220);
    var maxPerLayer = Object.keys(layers).reduce(function (m, l) { return Math.max(m, layers[l].length); }, 1);
    var h = opts.height || Math.max(360, maxPerLayer * 86 + 60);
    var pos = {};

    Object.keys(layers).sort(function (a, b) { return Number(a) - Number(b); }).forEach(function (lKey) {
      var list = layers[lKey];
      var lNum = Number(lKey);
      var x = maxLayer === 1 ? w / 2 : 95 + ((lNum - 1) * (w - 190)) / Math.max(1, maxLayer - 1);
      list.forEach(function (n, idx) {
        var y = (h / (list.length + 1)) * (idx + 1);
        pos[n.id] = { x: x, y: y };
      });
    });

    function escX(s) {
      return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
        return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
      });
    }

    var out = ['<svg class="trn-graph-svg" viewBox="0 0 ' + w + ' ' + h + '" width="100%" height="' + h + '" xmlns="http://www.w3.org/2000/svg">'];
    out.push('<rect width="' + w + '" height="' + h + '" rx="12" fill="#080808" stroke="rgba(255,255,255,0.08)"/>');
    edges.forEach(function (e) {
      var a = pos[e.from], b = pos[e.to];
      if (!a || !b) return;
      out.push('<line x1="' + a.x.toFixed(1) + '" y1="' + a.y.toFixed(1) + '" x2="' + b.x.toFixed(1) + '" y2="' + b.y.toFixed(1) + '" stroke="#3a9cff" stroke-opacity="0.5" stroke-width="1.8"/>');
      var mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
      if (e.amount) {
        out.push('<text x="' + mx.toFixed(1) + '" y="' + (my - 4).toFixed(1) + '" fill="#19ffb6" font-size="9.5" text-anchor="middle" font-family="monospace">' + escX(e.amount.toLocaleString('en-IN')) + '</text>');
      }
    });
    nodes.forEach(function (n) {
      var p = pos[n.id];
      if (!p) return;
      var color = n.layer === 1 ? '#e63946' : (n.inAmt > 0 && n.outAmt > 0 ? '#f2a93a' : '#19ffb6');
      out.push('<circle cx="' + p.x.toFixed(1) + '" cy="' + p.y.toFixed(1) + '" r="15" fill="' + color + '" fill-opacity="0.22" stroke="' + color + '" stroke-width="2"/>');
      out.push('<text x="' + p.x.toFixed(1) + '" y="' + (p.y + 26).toFixed(1) + '" fill="#ffffff" font-size="10" text-anchor="middle" font-family="monospace">' + escX(n.id.slice(0, 20)) + '</text>');
      if (n.bank) {
        out.push('<text x="' + p.x.toFixed(1) + '" y="' + (p.y + 37).toFixed(1) + '" fill="#7a7a7a" font-size="8.5" text-anchor="middle">' + escX(n.bank.slice(0, 22)) + '</text>');
      }
    });
    out.push('</svg>');
    return out.join('');
  }

  function parsePhonePeStatement(text) {
    var bank = parseBankStatement(text);
    if (bank.error) return bank;
    var handles = {};
    bank.extracted.upis.forEach(function (u) {
      var h = u.split('@')[1];
      if (h) handles[h] = true;
    });
    bank.handles = Object.keys(handles);
    return bank;
  }

  return {
    parseAmount: parseAmount,
    extractIdentifiers: extractIdentifiers,
    parseBankStatement: parseBankStatement,
    parseNccrpTrail: parseNccrpTrail,
    renderTrailGraphSvg: renderTrailGraphSvg,
    parsePhonePeStatement: parsePhonePeStatement
  };
})();
