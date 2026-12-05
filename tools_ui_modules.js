/* Trinetra Client Console — Extended Investigation Tool Renderers (Financial, Suspect, Geo/Net, Directories & Utilities) */
(function () {
  'use strict';
  if (typeof TRN_TOOLS === 'undefined') return;

  function $(sel, root) { return (root || document).querySelector(sel); }
  function $all(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }
  var esc = TRN_TOOLS.esc;

  function fmtMoney(n) {
    return Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  TRN_TOOLS.registerTools([
    { key: 'arthagya', cat: 'finance', code: 'FIN', name: 'Bank Statement Analyzer', desc: 'Client-side CSV/TSV bank statement analysis: cashflow, counterparties, pass-through alerts & IFSC/UPI enrichment.' },
    { key: 'ng_graphs', cat: 'finance', code: 'NCCRP', name: 'NCCRP Money-Trail Graph', desc: 'Visualize multi-layer fraud transaction trails, detect mule accounts & trace flow across banks.' },
    { key: 'phonepe', cat: 'finance', code: 'PAY', name: 'PhonePe / UPI Analyzer', desc: 'Client-side UPI/PhonePe statement analysis with NPCI handle & mobile subscriber enrichment.' },
    { key: 'tsdp', cat: 'finance', code: 'TSDP', name: 'Transaction Text Parser', desc: 'Extract UTRs, VPAs, IFSCs, amounts & accounts from pasted payment alerts/OCR text and batch-enrich.' },
    { key: 'upi', cat: 'finance', code: 'UPI', name: 'UPI Handle & VPA Decoder', desc: 'Decode full UPI VPA addresses, PSP apps and embedded mobile numbers via NPCI registry.' },
    { key: 'ifsc', cat: 'finance', code: 'IFSC', name: 'IFSC & Branch Lookup', desc: 'Search bank branches by IFSC code or bank name with MICR, address and branch coordinates.' },
    { key: 'atm', cat: 'finance', code: 'ATM', name: 'ATM Terminal Lookup', desc: 'Search ATM terminal IDs and bank ATM locations from local PostgreSQL.' },
    { key: 'si', cat: 'suspect', code: 'SI', name: 'Suspect Intelligence', desc: 'Search crime/arrest dossiers by accused name, relative, locality, district, act or crime number with photos.' },
    { key: 'vajra', cat: 'suspect', code: 'VAJRA', name: 'Case Workspace & Link Board', desc: 'Per-officer persistent investigation board for pinning entities, relationship edges and case notes.' }
  ]);

  // ---- Bank Statement Analyzer (/arthagya)
  var bankState = { parsed: null, enrich: null };
  TRN_TOOLS.registerRenderer('arthagya', function (body, out) {
    var ctx = TRN_TOOLS.ctx();
    body.innerHTML =
      '<div class="alert alert-info">Bank statements are parsed locally in your browser and never uploaded to the server.</div>' +
      '<label class="dropzone"><input type="file" id="fin-file" accept=".csv,.tsv,.txt" class="hidden">Load Bank Statement CSV / TSV</label>' +
      '<textarea id="fin-paste" rows="5" placeholder="Or paste bank statement CSV/TSV rows (Date, Narration, Debit, Credit, Balance)…"></textarea>' +
      '<div class="row" style="margin-top:10px">' +
        '<button class="btn btn-primary" id="fin-run" type="button">Analyze Statement</button>' +
        '<button class="btn" id="fin-enrich" type="button">Enrich Embedded IFSC / UPI</button>' +
      '</div>';

    $('#fin-file', body).addEventListener('change', function (e) {
      var f = e.target.files && e.target.files[0];
      if (!f) return;
      f.text().then(function (txt) {
        var res = TRN_FINANCE.parseBankStatement(txt);
        if (res.error) return ctx.toast(res.error, 'error');
        bankState.parsed = res;
        bankState.enrich = null;
        paintBank(out);
      });
    });

    $('#fin-run', body).addEventListener('click', function () {
      var txt = $('#fin-paste', body).value.trim();
      if (!txt) return ctx.toast('Upload or paste a bank statement.', 'error');
      var res = TRN_FINANCE.parseBankStatement(txt);
      if (res.error) return ctx.toast(res.error, 'error');
      bankState.parsed = res;
      bankState.enrich = null;
      paintBank(out);
    });

    $('#fin-enrich', body).addEventListener('click', function (ev) {
      if (!bankState.parsed) return ctx.toast('Analyze a statement first.', 'error');
      var ex = bankState.parsed.extracted;
      var handles = (ex.upis || []).map(function (u) { return u.split('@')[1] || ''; }).filter(Boolean);
      var btn = ev.currentTarget;
      ctx.busy(btn, true);
      ctx.call('finance_enrich', { ifscs: ex.ifscs || [], handles: handles, bins: [] }).then(function (d) {
        ctx.busy(btn, false);
        bankState.enrich = d;
        paintBank(out);
      }, function (e) { ctx.busy(btn, false); ctx.fail(e); });
    });

    if (bankState.parsed) paintBank(out);
  });

  function paintBank(out) {
    var d = bankState.parsed;
    if (!d) { out.innerHTML = ''; return; }
    var s = d.summary;
    var ch = s.channels || {};
    var html = '<div class="card"><h2>Cashflow &amp; Pattern Summary</h2>' +
      TRN_TOOLS.statTiles([
        ['Transactions', s.txCount],
        ['Total Credit (INR)', fmtMoney(s.totalCredit)],
        ['Total Debit (INR)', fmtMoney(s.totalDebit)],
        ['Net Flow (INR)', fmtMoney(s.netFlow)],
        ['UPI / IMPS / NEFT', (ch.UPI || 0) + ' / ' + (ch.IMPS || 0) + ' / ' + (ch.NEFT || 0)],
        ['IFSC / UPI Found', d.extracted.ifscs.length + ' / ' + d.extracted.upis.length]
      ]);

    if (d.alerts && d.alerts.length) {
      html += d.alerts.map(function (a) { return '<div class="alert alert-warning">' + esc(a) + '</div>'; }).join('');
    }

    html += '<h3>Top Counterparties</h3><div class="table-wrap scroll"><table><thead><tr><th>Counterparty</th><th>Txns</th><th>Total Debit</th><th>Total Credit</th></tr></thead><tbody>' +
      d.counterparties.slice(0, 40).map(function (c) {
        return '<tr><td class="mono">' + esc(c.name) + '</td><td>' + c.count + '</td><td>' + fmtMoney(c.debit) + '</td><td>' + fmtMoney(c.credit) + '</td></tr>';
      }).join('') +
      '</tbody></table></div>';

    if (d.monthly.length) {
      html += '<h3 style="margin-top:14px">Monthly Breakdown</h3><div class="table-wrap"><table><thead><tr><th>Month</th><th>Txns</th><th>Debit</th><th>Credit</th></tr></thead><tbody>' +
        d.monthly.map(function (m) {
          return '<tr><td class="mono">' + esc(m.month) + '</td><td>' + m.count + '</td><td>' + fmtMoney(m.debit) + '</td><td>' + fmtMoney(m.credit) + '</td></tr>';
        }).join('') + '</tbody></table></div>';
    }
    html += '</div>';

    if (bankState.enrich) {
      var en = bankState.enrich;
      var ifscRows = Object.keys(en.ifscs || {}).map(function (k) {
        var b = en.ifscs[k];
        return '<tr><td class="mono">' + esc(k) + '</td><td>' + esc(b.bankName) + '</td><td>' + esc(b.branchName) + '</td><td>' + esc([b.city, b.state].filter(Boolean).join(', ')) + '</td></tr>';
      });
      var upiRows = Object.keys(en.handles || {}).map(function (h) {
        return '<tr><td class="mono">@' + esc(h) + '</td><td>' + esc(JSON.stringify(en.handles[h])) + '</td></tr>';
      });
      if (ifscRows.length || upiRows.length) {
        html += '<div class="card"><h2>Enriched IFSC &amp; UPI Handles</h2>' +
          (ifscRows.length ? '<div class="table-wrap"><table><thead><tr><th>IFSC</th><th>Bank</th><th>Branch</th><th>Location</th></tr></thead><tbody>' + ifscRows.join('') + '</tbody></table></div>' : '') +
          (upiRows.length ? '<div class="table-wrap" style="margin-top:10px"><table><thead><tr><th>Handle</th><th>NPCI PSP Mapping</th></tr></thead><tbody>' + upiRows.join('') + '</tbody></table></div>' : '') +
          '</div>';
      }
    }
    out.innerHTML = html;
  }

  // ---- NCCRP Money-Trail Graph (/ng/graphs)
  var trailState = { data: null };
  TRN_TOOLS.registerRenderer('ng_graphs', function (body, out) {
    var ctx = TRN_TOOLS.ctx();
    body.innerHTML =
      '<label class="dropzone"><input type="file" id="ng-file" accept=".csv,.tsv,.txt" class="hidden">Load Layer-wise Transaction Trail CSV / TSV</label>' +
      '<textarea id="ng-paste" rows="5" placeholder="Layer,From Account,From Bank,To Account,To Bank,Amount,UTR (or lines: ACCT_A -> ACCT_B : 50000)"></textarea>' +
      '<div class="row" style="margin-top:10px"><button class="btn btn-primary" id="ng-run" type="button">Build Trail Graph</button></div>';

    function runTxt(txt) {
      var d = TRN_FINANCE.parseNccrpTrail(txt);
      if (!d.nodes.length) return ctx.toast('No transaction trail edges found.', 'error');
      trailState.data = d;
      paintTrail(out);
    }
    $('#ng-file', body).addEventListener('change', function (e) {
      var f = e.target.files && e.target.files[0];
      if (f) f.text().then(runTxt);
    });
    $('#ng-run', body).addEventListener('click', function () {
      runTxt($('#ng-paste', body).value.trim());
    });
    if (trailState.data) paintTrail(out);
  });

  function paintTrail(out) {
    var d = trailState.data;
    if (!d) return;
    out.innerHTML =
      '<div class="card"><h2>Transaction Trail Flow (' + d.nodes.length + ' Accounts · ' + d.edges.length + ' Transfers)</h2>' +
      TRN_TOOLS.statTiles([
        ['Accounts / Nodes', d.nodes.length],
        ['Transfers / Edges', d.edges.length],
        ['Pass-Through Mules', d.mules.length],
        ['Total Flow (INR)', fmtMoney(d.totalFlow)]
      ]) +
      '<div class="trn-graph-wrap">' + TRN_FINANCE.renderTrailGraphSvg(d) + '</div>' +
      (d.mules.length ? '<h3 style="margin-top:14px">Intermediate Pass-Through / Mule Accounts</h3><div class="table-wrap"><table><thead><tr><th>Account</th><th>Bank</th><th>Inflow</th><th>Outflow</th><th>Txns</th></tr></thead><tbody>' +
        d.mules.map(function (m) {
          return '<tr><td class="mono">' + esc(m.id) + '</td><td>' + esc(m.bank || '—') + '</td><td>' + fmtMoney(m.inAmt) + '</td><td>' + fmtMoney(m.outAmt) + '</td><td>' + m.txCount + '</td></tr>';
        }).join('') + '</tbody></table></div>' : '') +
      '</div>';
  }

  // ---- PhonePe / UPI Analyzer (/phonepe)
  TRN_TOOLS.registerRenderer('phonepe', function (body, out) {
    var ctx = TRN_TOOLS.ctx();
    body.innerHTML =
      '<label class="dropzone"><input type="file" id="pp-file" accept=".csv,.tsv,.txt" class="hidden">Load PhonePe / UPI Statement CSV / TSV</label>' +
      '<textarea id="pp-paste" rows="5" placeholder="Or paste PhonePe / UPI transaction table rows…"></textarea>' +
      '<div class="row" style="margin-top:10px"><button class="btn btn-primary" id="pp-run" type="button">Analyze UPI Statement</button></div>';

    function run(txt) {
      var res = TRN_FINANCE.parsePhonePeStatement(txt);
      if (res.error) return ctx.toast(res.error, 'error');
      bankState.parsed = res;
      bankState.enrich = null;
      paintBank(out);
    }
    $('#pp-file', body).addEventListener('change', function (e) {
      var f = e.target.files && e.target.files[0];
      if (f) f.text().then(run);
    });
    $('#pp-run', body).addEventListener('click', function () { run($('#pp-paste', body).value.trim()); });
  });

  // ---- TSDP (Transaction Screenshot / Text Parser)
  TRN_TOOLS.registerRenderer('tsdp', function (body, out) {
    var ctx = TRN_TOOLS.ctx();
    body.innerHTML =
      '<div class="field"><label for="tsdp-txt">Paste payment SMS, email alert, or OCR text from screenshot</label>' +
        '<textarea id="tsdp-txt" rows="6" placeholder="Paste UPI alert / transaction receipt text containing UTR, VPA, IFSC, amount…"></textarea></div>' +
      '<button class="btn btn-primary" id="tsdp-run" type="button">Extract &amp; Enrich Identifiers</button>';

    $('#tsdp-run', body).addEventListener('click', function (ev) {
      var txt = $('#tsdp-txt', body).value.trim();
      if (!txt) return ctx.toast('Paste transaction text first.', 'error');
      var ids = TRN_FINANCE.extractIdentifiers(txt);
      var handles = ids.upis.map(function (u) { return u.split('@')[1] || ''; }).filter(Boolean);
      var btn = ev.currentTarget;
      ctx.busy(btn, true);
      ctx.call('finance_enrich', { ifscs: ids.ifscs, handles: handles, bins: [] }).then(function (en) {
        ctx.busy(btn, false);
        out.innerHTML = '<div class="card"><h2>Extracted Financial Identifiers</h2>' +
          '<div class="kv">' +
            '<div class="k">UTR / Ref Numbers</div><div class="v mono">' + esc(ids.utrs.join(', ') || '—') + '</div>' +
            '<div class="k">UPI VPAs</div><div class="v mono">' + esc(ids.upis.join(', ') || '—') + '</div>' +
            '<div class="k">IFSC Codes</div><div class="v mono">' + esc(ids.ifscs.join(', ') || '—') + '</div>' +
            '<div class="k">Amounts</div><div class="v mono">' + esc(ids.amounts.join(', ') || '—') + '</div>' +
            '<div class="k">Accounts</div><div class="v mono">' + esc(ids.accounts.join(', ') || '—') + '</div>' +
            '<div class="k">Mobile Numbers</div><div class="v">' + (ids.phones.length ? ids.phones.map(function (p) { return '<button type="button" class="linkish mono" data-pivot-phone="' + esc(p) + '">' + esc(p) + '</button>'; }).join(', ') : '—') + '</div>' +
          '</div>' +
          (Object.keys(en.ifscs || {}).length ? '<h3 style="margin-top:12px">Bank Branches</h3><div class="table-wrap"><table><thead><tr><th>IFSC</th><th>Bank</th><th>Branch</th><th>City</th></tr></thead><tbody>' +
            Object.keys(en.ifscs).map(function (k) { var b = en.ifscs[k]; return '<tr><td class="mono">' + esc(k) + '</td><td>' + esc(b.bankName) + '</td><td>' + esc(b.branchName) + '</td><td>' + esc(b.city) + '</td></tr>'; }).join('') +
            '</tbody></table></div>' : '') +
          (Object.keys(en.handles || {}).length ? '<h3 style="margin-top:12px">UPI Handle PSPs</h3><div class="table-wrap"><table><thead><tr><th>Handle</th><th>Apps / Bank</th></tr></thead><tbody>' +
            Object.keys(en.handles).map(function (h) { return '<tr><td class="mono">@' + esc(h) + '</td><td>' + esc(JSON.stringify(en.handles[h])) + '</td></tr>'; }).join('') +
            '</tbody></table></div>' : '') +
          '</div>';
        TRN_TOOLS.wirePivots(out);
      }, function (e) { ctx.busy(btn, false); ctx.fail(e); });
    });
  });

  // ---- UPI / IFSC / ATM quick launchers
  TRN_TOOLS.registerRenderer('upi', function (body, out) {
    var ctx = TRN_TOOLS.ctx();
    body.innerHTML = '<div class="search-box"><input id="upi-q" type="search" placeholder="Full VPA (user@handle) or @handle"><button class="btn btn-primary" id="upi-go" type="button">Decode UPI</button></div>';
    $('#upi-go', body).addEventListener('click', function (ev) {
      var q = $('#upi-q', body).value.trim();
      if (!q) return ctx.toast('Enter a UPI VPA or handle.', 'error');
      var handle = q.indexOf('@') !== -1 ? q.split('@')[1] : q;
      var targets = [{ apiId: 'NPCI', fn: 'adminTestLookup', args: ['', handle], label: 'UPI handle' }];
      var mob = TRN_TELECOM.normPhone10(q.split('@')[0]);
      if (mob) targets.push({ apiId: 'SDR', fn: 'adminTestCurrentOwner', args: [mob], label: 'Mobile in VPA' });
      var btn = ev.currentTarget;
      ctx.busy(btn, true);
      ctx.call('lookup_many', { query: q, targets: targets }).then(function (res) {
        ctx.busy(btn, false);
        var m = TRN.buildReport(q, res.results || [], ctx.catalog(), '');
        out.innerHTML = '<div class="card report">' + TRN.reportBodyHtml(m) + '</div>';
        TRN_TOOLS.wirePivots(out);
      }, function (e) { ctx.busy(btn, false); ctx.fail(e); });
    });
  });

  TRN_TOOLS.registerRenderer('ifsc', function (body, out) {
    var ctx = TRN_TOOLS.ctx();
    body.innerHTML = '<div class="search-box"><input id="ifsc-q" type="search" placeholder="11-character IFSC code or bank name"><button class="btn btn-primary" id="ifsc-go" type="button">Lookup IFSC / Bank</button></div>';
    $('#ifsc-go', body).addEventListener('click', function (ev) {
      var q = $('#ifsc-q', body).value.trim();
      if (!q) return ctx.toast('Enter an IFSC code or bank name.', 'error');
      var isIfsc = /^[A-Z]{4}0[A-Z0-9]{6}$/i.test(q);
      var targets = [isIfsc ? { apiId: 'BANK', fn: 'adminTestIfscLookup', args: [q.toUpperCase()], label: 'Branch' }
        : { apiId: 'BANK', fn: 'adminTestBankLookup', args: [q, 'branch'], label: 'Branches' }];
      var btn = ev.currentTarget;
      ctx.busy(btn, true);
      ctx.call('lookup_many', { query: q, targets: targets }).then(function (res) {
        ctx.busy(btn, false);
        var m = TRN.buildReport(q, res.results || [], ctx.catalog(), '');
        out.innerHTML = '<div class="card report">' + TRN.reportBodyHtml(m) + '</div>';
      }, function (e) { ctx.busy(btn, false); ctx.fail(e); });
    });
  });

  TRN_TOOLS.registerRenderer('atm', function (body, out) {
    var ctx = TRN_TOOLS.ctx();
    body.innerHTML = '<div class="search-box"><input id="atm-q" type="search" placeholder="ATM Terminal ID or Bank Name"><button class="btn btn-primary" id="atm-go" type="button">Lookup ATM</button></div>';
    $('#atm-go', body).addEventListener('click', function (ev) {
      var q = $('#atm-q', body).value.trim();
      if (!q) return ctx.toast('Enter an ATM ID or bank name.', 'error');
      var targets = q.indexOf(' ') === -1 ? [{ apiId: 'BANK', fn: 'adminTestAtmIdLookup', args: [q], label: 'ATM' }]
        : [{ apiId: 'BANK', fn: 'adminTestBankLookup', args: [q, 'atm'], label: 'Bank ATMs' }];
      var btn = ev.currentTarget;
      ctx.busy(btn, true);
      ctx.call('lookup_many', { query: q, targets: targets }).then(function (res) {
        ctx.busy(btn, false);
        var m = TRN.buildReport(q, res.results || [], ctx.catalog(), '');
        out.innerHTML = '<div class="card report">' + TRN.reportBodyHtml(m) + '</div>';
      }, function (e) { ctx.busy(btn, false); ctx.fail(e); });
    });
  });

  // ---- Suspect Intelligence (/si)
  TRN_TOOLS.registerRenderer('si', function (body, out) {
    var ctx = TRN_TOOLS.ctx();
    body.innerHTML =
      '<div class="grid-2">' +
        '<div class="field"><label for="si-q">Suspect Name / Relative / Address / Crime No</label><input id="si-q" type="text" placeholder="Name, house, locality, section or crime no"></div>' +
        '<div class="field"><label for="si-dist">District (optional)</label><input id="si-dist" type="text" placeholder="District name"></div>' +
      '</div>' +
      '<button class="btn btn-primary" id="si-go" type="button">Search Suspect Dossiers</button>';

    $('#si-go', body).addEventListener('click', function (ev) {
      var q = $('#si-q', body).value.trim();
      var dist = $('#si-dist', body).value.trim();
      var btn = ev.currentTarget;
      ctx.busy(btn, true);
      ctx.call('lookup_many', {
        query: q || dist,
        targets: [{ apiId: 'CRIME', fn: 'crimeSearchSuspects', args: [q, dist, ''], label: 'Suspect Intelligence' }]
      }).then(function (res) {
        ctx.busy(btn, false);
        var item = (res.results || [])[0];
        if (!item || !item.ok) return ctx.toast((item && item.error) || 'Search failed.', 'error');
        var list = (item.result && item.result.suspects) || [];
        if (!list.length) {
          out.innerHTML = '<div class="card"><div class="empty">No matching suspect records found.</div></div>';
          return;
        }
        out.innerHTML = '<div class="card"><h2>Suspect Dossiers (' + list.length + ')</h2>' +
          '<div class="tools-grid">' +
          list.map(function (s) {
            return '<div class="card raised" style="margin:0">' +
              (s.photoDataUri ? '<img src="' + s.photoDataUri + '" alt="Photo" style="width:100%;max-height:180px;object-fit:contain;border-radius:8px;margin-bottom:8px">' : '') +
              '<div><span class="tag info">' + esc(s.source) + '</span> <span class="tag">' + esc((s.crimeNo || '') + '/' + (s.year || '')) + '</span></div>' +
              '<h3 style="margin-top:8px;color:var(--text)">' + esc(s.name) + '</h3>' +
              '<div class="small muted">' + esc([s.age ? ('Age ' + s.age) : '', s.sex, s.relative ? ('Rel: ' + s.relative) : ''].filter(Boolean).join(' · ')) + '</div>' +
              '<div class="small" style="margin-top:4px">' + esc([s.house, s.address].filter(Boolean).join(', ') || '—') + '</div>' +
              '<div class="tiny muted" style="margin-top:4px">' + esc([s.officeName, s.district, s.actSection].filter(Boolean).join(' · ')) + '</div>' +
            '</div>';
          }).join('') +
          '</div></div>';
      }, function (e) { ctx.busy(btn, false); ctx.fail(e); });
    });
  });

  // ---- Vajra Case Workspace & Link Board (/vajra)
  var vajraState = { boards: [], active: { id: '', title: '', caseRef: '', notes: '', graph: { nodes: [], edges: [] } } };
  TRN_TOOLS.registerRenderer('vajra', function (body, out) {
    var ctx = TRN_TOOLS.ctx();
    body.innerHTML =
      '<div class="row" style="margin-bottom:10px">' +
        '<select id="vj-pick" style="max-width:300px"><option value="">+ New Case Board</option></select>' +
        '<button class="btn btn-sm" id="vj-reload" type="button">Reload Boards</button>' +
      '</div>' +
      '<div class="grid-2">' +
        '<div class="field"><label>Board Title</label><input id="vj-title" type="text" placeholder="Case Investigation Title" value="' + esc(vajraState.active.title) + '"></div>' +
        '<div class="field"><label>Case / FIR Ref</label><input id="vj-case" type="text" placeholder="Crime No / Year / Station" value="' + esc(vajraState.active.caseRef) + '"></div>' +
      '</div>' +
      '<div class="field"><label>Investigation Notes</label><textarea id="vj-notes" rows="3" placeholder="Case summary and operational notes…">' + esc(vajraState.active.notes) + '</textarea></div>' +
      '<div class="grid-2">' +
        '<div class="field"><label>Pin Entity (Node)</label><div class="row"><input id="vj-node" type="text" placeholder="Mobile / IMEI / Account / Name"><select id="vj-kind" style="max-width:130px"><option value="phone">Phone</option><option value="person">Person</option><option value="id">ID/IMEI</option><option value="crime">Case</option></select><button class="btn btn-sm" id="vj-add-node" type="button">Pin</button></div></div>' +
        '<div class="field"><label>Link Two Entities</label><div class="row"><input id="vj-e1" type="text" placeholder="From" style="max-width:120px"><input id="vj-e2" type="text" placeholder="To" style="max-width:120px"><input id="vj-rel" type="text" placeholder="Relation" style="max-width:110px"><button class="btn btn-sm" id="vj-add-edge" type="button">Link</button></div></div>' +
      '</div>' +
      '<div class="row"><button class="btn btn-primary" id="vj-save" type="button">Save Board</button><button class="btn btn-danger" id="vj-del" type="button">Delete Board</button></div>';

    function loadBoards() {
      ctx.call('board_list', {}).then(function (d) {
        vajraState.boards = d.boards || [];
        var sel = $('#vj-pick', body);
        if (!sel) return;
        sel.innerHTML = '<option value="">+ New Case Board</option>' +
          vajraState.boards.map(function (b) { return '<option value="' + esc(b.id) + '"' + (b.id === vajraState.active.id ? ' selected' : '') + '>' + esc(b.title + (b.caseRef ? ' (' + b.caseRef + ')' : '')) + '</option>'; }).join('');
      }, ctx.fail);
    }

    $('#vj-reload', body).addEventListener('click', loadBoards);
    $('#vj-pick', body).addEventListener('change', function (e) {
      var id = e.target.value;
      var found = vajraState.boards.filter(function (b) { return b.id === id; })[0];
      vajraState.active = found ? JSON.parse(JSON.stringify(found)) : { id: '', title: '', caseRef: '', notes: '', graph: { nodes: [], edges: [] } };
      $('#vj-title', body).value = vajraState.active.title || '';
      $('#vj-case', body).value = vajraState.active.caseRef || '';
      $('#vj-notes', body).value = vajraState.active.notes || '';
      paintVajra(out);
    });
    $('#vj-add-node', body).addEventListener('click', function () {
      var lbl = $('#vj-node', body).value.trim();
      var kind = $('#vj-kind', body).value;
      if (!lbl) return;
      var g = vajraState.active.graph || { nodes: [], edges: [] };
      if (!g.nodes.some(function (n) { return n.id === lbl; })) {
        g.nodes.push({ id: lbl, kind: kind, label: lbl, sub: kind.toUpperCase() });
      }
      vajraState.active.graph = g;
      $('#vj-node', body).value = '';
      paintVajra(out);
    });
    $('#vj-add-edge', body).addEventListener('click', function () {
      var f = $('#vj-e1', body).value.trim(), t = $('#vj-e2', body).value.trim(), r = $('#vj-rel', body).value.trim();
      if (!f || !t) return;
      var g = vajraState.active.graph || { nodes: [], edges: [] };
      [f, t].forEach(function (lbl) {
        if (!g.nodes.some(function (n) { return n.id === lbl; })) g.nodes.push({ id: lbl, kind: 'person', label: lbl, sub: '' });
      });
      g.edges.push({ from: f, to: t, rel: r || 'LINK' });
      vajraState.active.graph = g;
      paintVajra(out);
    });
    $('#vj-save', body).addEventListener('click', function (ev) {
      var title = $('#vj-title', body).value.trim();
      if (!title) return ctx.toast('Enter a board title.', 'error');
      vajraState.active.title = title;
      vajraState.active.caseRef = $('#vj-case', body).value.trim();
      vajraState.active.notes = $('#vj-notes', body).value;
      var btn = ev.currentTarget;
      ctx.busy(btn, true);
      ctx.call('board_save', {
        id: vajraState.active.id,
        title: vajraState.active.title,
        caseRef: vajraState.active.caseRef,
        notes: vajraState.active.notes,
        graph: vajraState.active.graph
      }).then(function (res) {
        ctx.busy(btn, false);
        vajraState.active.id = res.id;
        ctx.toast('Case board saved.', 'success');
        loadBoards();
      }, function (e) { ctx.busy(btn, false); ctx.fail(e); });
    });
    $('#vj-del', body).addEventListener('click', function () {
      if (!vajraState.active.id) return;
      ctx.call('board_delete', { id: vajraState.active.id }).then(function () {
        vajraState.active = { id: '', title: '', caseRef: '', notes: '', graph: { nodes: [], edges: [] } };
        ctx.toast('Board deleted.', 'success');
        loadBoards();
        paintVajra(out);
      }, ctx.fail);
    });

    loadBoards();
    paintVajra(out);
  });

  function paintVajra(out) {
    var g = (vajraState.active && vajraState.active.graph) || { nodes: [], edges: [] };
    out.innerHTML = '<div class="card"><h2>Board Link Graph (' + g.nodes.length + ' Entities · ' + g.edges.length + ' Links)</h2>' +
      '<div class="trn-graph-wrap">' + TRN_TELECOM.renderLinkGraphSvg(g) + '</div></div>';
    TRN_TOOLS.wirePivots(out);
  }

  // ---- P2: Digital Forensics, Geo & Directories ----
  TRN_TOOLS.registerTools([
    { key: 'mac', cat: 'internet', code: 'MAC', name: 'MAC & OUI Vendor Lookup', desc: 'Bulk MAC address normalization, randomized LAA bit check and IEEE OUI vendor lookup.' },
    { key: 'mcc', cat: 'telecom', code: 'MCC', name: 'MCC-MNC Global Lookup', desc: 'Decode Mobile Country & Network Codes for India and international roaming IMSI prefixes.' },
    { key: 'ipi', cat: 'internet', code: 'IP', name: 'Bulk IP Intelligence', desc: 'Batch IPv4/IPv6 CIDR ownership, app mapping and ISP/ASN proxy check.' },
    { key: 'domain', cat: 'internet', code: 'DNS', name: 'Domain & Live RDAP Intel', desc: 'Static WHOIS archive (2016-18), live RDAP & OSINT collection probe.' },
    { key: 'google', cat: 'internet', code: 'GGL', name: 'Google Takeout / LERS Analyzer', desc: 'Parse Google Location History JSON & LERS dumps in-browser; enrich IPs/phones and plot fixes.' },
    { key: 'tipline', cat: 'suspect', code: 'TIP', name: 'CyberTipline Processor', desc: 'Parse NCMEC CyberTipline report text in-browser: UTC->IST conversion, IP/hash/phone extraction & enrichment.' },
    { key: 'llm', cat: 'location', code: 'GEO', name: 'Lat-Long Mapper & Nearby POIs', desc: 'Plot decimal/DMS coordinates on Leaflet, measure distances & find nearby Cell Towers, PS and Toll Plazas.' },
    { key: 'sugam', cat: 'location', code: 'RTE', name: 'Sugam Route & Speed Check', desc: 'Analyze ordered waypoints (Lat, Lon, Timestamp) for distance, travel speed & impossible-travel alerts.' },
    { key: 'tollplaza', cat: 'location', code: 'TOLL', name: 'NHAI Toll Plaza & FASTag', desc: 'Search NHAI toll plazas and analyze FASTag crossing sequences with inter-plaza speed checks.' },
    { key: 'nodal', cat: 'utilities', code: 'NDL', name: 'Nodal Officers Directory', desc: 'Search Telecom, Bank, UPI & Social Media Nodal Officer compliance contacts and draft LEA notices.' },
    { key: 'ps', cat: 'utilities', code: 'PS', name: 'Police Station Directory', desc: 'Search Pan-India Police Station contacts, districts and coordinates.' }
  ]);

  function plotPointsOnMap(el, pts) {
    if (!el || typeof L === 'undefined' || !pts.length) return;
    var map = L.map(el).setView([pts[0].lat, pts[0].lon], 11);
    var dark = L.tileLayer('https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png', { attribution: '© OSM © CARTO', maxZoom: 19 }).addTo(map);
    var osm = L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { attribution: '© OpenStreetMap', maxZoom: 19 });
    L.control.layers({ Dark: dark, Street: osm }).addTo(map);
    var latlngs = [];
    pts.forEach(function (p, i) {
      if (!isFinite(p.lat) || !isFinite(p.lon)) return;
      latlngs.push([p.lat, p.lon]);
      L.circleMarker([p.lat, p.lon], { radius: 7, color: p.color || '#19ffb6', fillColor: p.color || '#19ffb6', fillOpacity: 0.75, weight: 2 })
        .bindPopup('<b>#' + (i + 1) + ' ' + esc(p.label || '') + '</b>' + (p.sub ? '<br>' + esc(p.sub) : '')).addTo(map);
    });
    if (latlngs.length > 1) {
      L.polyline(latlngs, { color: '#3a9cff', weight: 2, dashArray: '5,5' }).addTo(map);
      map.fitBounds(latlngs, { padding: [24, 24], maxZoom: 15 });
    }
    setTimeout(function () { map.invalidateSize(); }, 180);
  }

  // ---- MAC Lookup
  TRN_TOOLS.registerRenderer('mac', function (body, out) {
    var ctx = TRN_TOOLS.ctx();
    body.innerHTML =
      '<div class="field"><label for="mac-in">MAC addresses or 6-hex OUIs (comma or newline separated)</label>' +
        '<textarea id="mac-in" rows="4" placeholder="AA:BB:CC:DD:EE:FF or 6-hex OUI"></textarea></div>' +
      '<button class="btn btn-primary" id="mac-go" type="button">Lookup OUI Vendors</button>';
    $('#mac-go', body).addEventListener('click', function (ev) {
      var raw = $('#mac-in', body).value.trim();
      if (!raw) return ctx.toast('Enter at least one MAC address.', 'error');
      var btn = ev.currentTarget;
      ctx.busy(btn, true);
      ctx.call('lookup_many', {
        query: raw.slice(0, 60),
        targets: [{ apiId: 'MAC', fn: 'adminTestLookup', args: [raw], label: 'MAC OUI' }]
      }).then(function (res) {
        ctx.busy(btn, false);
        var item = (res.results || [])[0];
        var rows = (item && item.ok && item.result && item.result.results) || [];
        out.innerHTML = '<div class="card"><h2>MAC / OUI Results (' + rows.length + ')</h2><div class="table-wrap"><table>' +
          '<thead><tr><th>Input</th><th>Canonical</th><th>OUI</th><th>Vendor</th><th>Flags</th></tr></thead><tbody>' +
          rows.map(function (r) {
            var flags = [];
            if (r.isLocallyAdministered) flags.push('<span class="tag warn">Randomized / LAA</span>');
            if (r.isMulticast) flags.push('<span class="tag info">Multicast</span>');
            if (!flags.length) flags.push('<span class="tag good">Universal Unicast</span>');
            return '<tr><td class="mono">' + esc(r.input) + '</td><td class="mono">' + esc(r.canonical || '—') + '</td><td class="mono">' + esc(r.oui || '—') + '</td><td>' + esc(r.vendor || 'Not in OUI table') + '</td><td>' + flags.join(' ') + '</td></tr>';
          }).join('') +
          '</tbody></table></div></div>';
      }, function (e) { ctx.busy(btn, false); ctx.fail(e); });
    });
  });

  // ---- MCC-MNC Lookup
  TRN_TOOLS.registerRenderer('mcc', function (body, out) {
    var ctx = TRN_TOOLS.ctx();
    body.innerHTML =
      '<div class="grid-2">' +
        '<div class="field"><label for="mcc-q">MCC, Country or Network</label><input id="mcc-q" type="text" placeholder="3-digit MCC, country or operator"></div>' +
        '<div class="field"><label for="mnc-q">MNC (optional)</label><input id="mnc-q" type="text" placeholder="2-3 digit MNC"></div>' +
      '</div><button class="btn btn-primary" id="mcc-go" type="button">Search MCC-MNC</button>';
    $('#mcc-go', body).addEventListener('click', function (ev) {
      var q = $('#mcc-q', body).value.trim(), mnc = $('#mnc-q', body).value.trim();
      var btn = ev.currentTarget;
      ctx.busy(btn, true);
      ctx.call('lookup_many', { query: q + ' ' + mnc, targets: [{ apiId: 'MCC_MNC', fn: 'adminTestLookup', args: [q, mnc], label: 'MCC-MNC' }] })
        .then(function (res) {
          ctx.busy(btn, false);
          var rows = (res.results && res.results[0] && res.results[0].result && res.results[0].result.results) || [];
          out.innerHTML = '<div class="card"><h2>MCC-MNC Matches (' + rows.length + ')</h2><div class="table-wrap scroll"><table>' +
            '<thead><tr><th>MCC</th><th>MNC</th><th>Country (ISD)</th><th>Network / Circle</th><th>Source</th></tr></thead><tbody>' +
            rows.map(function (r) {
              return '<tr><td class="mono">' + esc(r.mcc) + '</td><td class="mono">' + esc(r.mnc) + '</td><td>' + esc(r.country + (r.countryCode ? ' (+' + r.countryCode + ')' : '')) + '</td><td>' + esc(r.network) + '</td><td><span class="tag">' + esc(r.source) + '</span></td></tr>';
            }).join('') + '</tbody></table></div></div>';
        }, function (e) { ctx.busy(btn, false); ctx.fail(e); });
    });
  });

  // ---- Bulk IP & Domain Tools
  TRN_TOOLS.registerRenderer('ipi', function (body, out) {
    var ctx = TRN_TOOLS.ctx();
    body.innerHTML =
      '<div class="field"><label for="ipi-in">IPv4 / IPv6 addresses (up to 30)</label>' +
        '<textarea id="ipi-in" rows="4" placeholder="IPv4 or IPv6 addresses separated by commas or newlines"></textarea></div>' +
      '<button class="btn btn-primary" id="ipi-go" type="button">Enrich IPs</button>';
    $('#ipi-go', body).addEventListener('click', function (ev) {
      var ips = TRN_TELECOM.parseBulkTokens($('#ipi-in', body).value).slice(0, 30);
      if (!ips.length) return ctx.toast('Enter at least one IP address.', 'error');
      var btn = ev.currentTarget;
      ctx.busy(btn, true);
      ctx.call('ipdr_enrich', { ips: ips, phones: [] }).then(function (d) {
        ctx.busy(btn, false);
        var map = d.ips || {};
        out.innerHTML = '<div class="card"><h2>IP Ownership &amp; App Mapping</h2><div class="table-wrap"><table><thead><tr><th>IP</th><th>Range</th><th>Organization</th><th>Domain / App</th><th>Type</th></tr></thead><tbody>' +
          ips.map(function (ip) {
            var v = map[ip] || {};
            return '<tr><td class="mono">' + esc(ip) + '</td><td class="mono small">' + esc(v.rangeStart ? (v.rangeStart + ' - ' + v.rangeEnd) : '—') + '</td><td>' + esc(v.org || '—') + '</td><td>' + esc([v.domain, v.app].filter(Boolean).join(' · ') || '—') + '</td><td>' + esc(v.orgType || '—') + '</td></tr>';
          }).join('') + '</tbody></table></div></div>';
      }, function (e) { ctx.busy(btn, false); ctx.fail(e); });
    });
  });

  TRN_TOOLS.registerRenderer('domain', function (body, out) {
    var ctx = TRN_TOOLS.ctx();
    body.innerHTML =
      '<div class="search-box"><input id="dom-in" type="search" placeholder="Domain name (e.g. example.in)"><button class="btn btn-primary" id="dom-go" type="button">Inspect Domain</button></div>';
    $('#dom-go', body).addEventListener('click', function (ev) {
      var d = $('#dom-in', body).value.trim().toLowerCase();
      if (!d) return ctx.toast('Enter a domain name.', 'error');
      var btn = ev.currentTarget;
      ctx.busy(btn, true);
      ctx.call('lookup_many', {
        query: d,
        targets: [
          { apiId: 'DOMAIN', fn: 'adminTestLiveLookup', args: [d], label: 'WHOIS + Live RDAP' },
          { apiId: 'OSINT_COLLECTION', fn: 'adminTestLookup', args: [d, 'DOMAIN'], label: 'DNS / OSINT' }
        ]
      }).then(function (res) {
        ctx.busy(btn, false);
        var m = TRN.buildReport(d, res.results || [], ctx.catalog(), '');
        out.innerHTML = '<div class="card report">' + TRN.reportBodyHtml(m) + '</div>';
      }, function (e) { ctx.busy(btn, false); ctx.fail(e); });
    });
  });

  // ---- Google Takeout / LERS Analyzer
  TRN_TOOLS.registerRenderer('google', function (body, out) {
    var ctx = TRN_TOOLS.ctx();
    body.innerHTML =
      '<div class="alert alert-info">Google Takeout / LERS exports stay in your browser. Extracted IPs &amp; phones can be enriched via local PostgreSQL.</div>' +
      '<label class="dropzone"><input type="file" id="ggl-file" accept=".json,.csv,.tsv,.txt,.html" class="hidden">Load Google Takeout Location History JSON or LERS CSV/Text</label>' +
      '<textarea id="ggl-in" rows="5" placeholder="Or paste Google export / IP activity / subscriber block text here…"></textarea>' +
      '<div class="row" style="margin-top:10px"><button class="btn btn-primary" id="ggl-go" type="button">Parse &amp; Enrich</button></div>';

    function run(txt) {
      var res = TRN_GEONET.parseGoogleExport(txt);
      ctx.call('ipdr_enrich', { ips: res.ips.slice(0, 50), phones: res.phones.slice(0, 50) }).then(function (en) {
        out.innerHTML = '<div class="card"><h2>Google Export Findings</h2>' +
          TRN_TOOLS.statTiles([['IPs Found', res.ips.length], ['Phones Found', res.phones.length], ['Emails Found', res.emails.length], ['Geo Fixes', res.locations.length]]) +
          (res.ips.length ? '<h3>Extracted IPs</h3><div class="table-wrap scroll"><table><thead><tr><th>IP</th><th>Org / App</th></tr></thead><tbody>' +
            res.ips.slice(0, 50).map(function (ip) {
              var inf = en.ips && en.ips[ip];
              return '<tr><td class="mono">' + esc(ip) + '</td><td>' + esc(inf ? [inf.org, inf.app, inf.domain].filter(Boolean).join(' · ') : '—') + '</td></tr>';
            }).join('') + '</tbody></table></div>' : '') +
          (res.locations.length ? '<h3 style="margin-top:12px">Location History Map</h3><div class="rp-map" id="ggl-map"></div>' : '') +
          '</div>';
        if (res.locations.length) plotPointsOnMap($('#ggl-map', out), res.locations.slice(0, 200));
      }, ctx.fail);
    }
    $('#ggl-file', body).addEventListener('change', function (e) {
      var f = e.target.files && e.target.files[0];
      if (f) f.text().then(run);
    });
    $('#ggl-go', body).addEventListener('click', function () {
      var txt = $('#ggl-in', body).value.trim();
      if (!txt) return ctx.toast('Upload or paste Google export text.', 'error');
      run(txt);
    });
  });

  // ---- CyberTipline Processor
  TRN_TOOLS.registerRenderer('tipline', function (body, out) {
    var ctx = TRN_TOOLS.ctx();
    body.innerHTML =
      '<div class="alert alert-info">CyberTipline report text stays strictly in your browser. Only extracted public IPs &amp; phones are queried locally.</div>' +
      '<textarea id="tip-in" rows="6" placeholder="Paste CyberTipline report text / JSON / extracted PDF text…"></textarea>' +
      '<div class="row" style="margin-top:10px"><button class="btn btn-primary" id="tip-go" type="button">Process Tipline &amp; Enrich</button></div>';
    $('#tip-go', body).addEventListener('click', function (ev) {
      var txt = $('#tip-in', body).value.trim();
      if (!txt) return ctx.toast('Paste CyberTipline text first.', 'error');
      var res = TRN_GEONET.parseCyberTipline(txt);
      var btn = ev.currentTarget;
      ctx.busy(btn, true);
      ctx.call('ipdr_enrich', { ips: res.ips.slice(0, 50), phones: res.phones.slice(0, 50) }).then(function (en) {
        ctx.busy(btn, false);
        out.innerHTML = '<div class="card"><h2>CyberTipline Annexure Summary</h2>' +
          '<div class="kv">' +
            '<div class="k">Report IDs</div><div class="v mono">' + esc(res.reportIds.join(', ') || '—') + '</div>' +
            '<div class="k">Emails</div><div class="v mono">' + esc(res.emails.join(', ') || '—') + '</div>' +
            '<div class="k">Media Hashes</div><div class="v mono small">' + esc(res.hashes.join(', ') || '—') + '</div>' +
          '</div>' +
          (res.timestamps.length ? '<h3 style="margin-top:12px">UTC -> IST Timestamps</h3><div class="table-wrap"><table><thead><tr><th>UTC</th><th>IST (UTC+05:30)</th></tr></thead><tbody>' +
            res.timestamps.slice(0, 30).map(function (t) { return '<tr><td class="mono">' + esc(t.utc) + '</td><td class="mono">' + esc(t.ist) + '</td></tr>'; }).join('') +
            '</tbody></table></div>' : '') +
          (res.ips.length ? '<h3 style="margin-top:12px">IP Enrichment (For IPDR Requisition)</h3><div class="table-wrap"><table><thead><tr><th>IP</th><th>Range</th><th>ISP / Org</th></tr></thead><tbody>' +
            res.ips.map(function (ip) { var v = (en.ips && en.ips[ip]) || {}; return '<tr><td class="mono">' + esc(ip) + '</td><td class="mono small">' + esc(v.rangeStart ? v.rangeStart + ' - ' + v.rangeEnd : '—') + '</td><td>' + esc(v.org || '—') + '</td></tr>'; }).join('') +
            '</tbody></table></div>' : '') +
          '</div>';
      }, function (e) { ctx.busy(btn, false); ctx.fail(e); });
    });
  });

  // ---- Lat-Long Mapper (/llm)
  TRN_TOOLS.registerRenderer('llm', function (body, out) {
    var ctx = TRN_TOOLS.ctx();
    body.innerHTML =
      '<div class="field"><label for="llm-in">Coordinates (Decimal or DMS, one per line: lat, lon, optional label)</label>' +
        '<textarea id="llm-in" rows="5" placeholder="lat, lon, label (decimal or DMS format)"></textarea></div>' +
      '<div class="row">' +
        '<input id="llm-rad" type="number" value="3" min="0.5" max="50" step="0.5" style="max-width:120px" title="Radius km">' +
        '<button class="btn btn-primary" id="llm-plot" type="button">Plot Coordinates</button>' +
        '<button class="btn" id="llm-near" type="button">Find Nearby Towers / PS / Tolls (Point #1)</button>' +
      '</div>';

    $('#llm-plot', body).addEventListener('click', function () {
      var parsed = TRN_GEONET.parseCoordinates($('#llm-in', body).value);
      if (!parsed.points.length) return ctx.toast('No valid coordinates parsed.', 'error');
      out.innerHTML = '<div class="card"><h2>Plotted Coordinates (' + parsed.points.length + ' points · Path ' + parsed.totalKm.toFixed(2) + ' km)</h2><div class="rp-map" id="llm-map"></div></div>';
      plotPointsOnMap($('#llm-map', out), parsed.points);
    });

    $('#llm-near', body).addEventListener('click', function (ev) {
      var parsed = TRN_GEONET.parseCoordinates($('#llm-in', body).value);
      if (!parsed.points.length) return ctx.toast('Enter at least one coordinate first.', 'error');
      var pt = parsed.points[0];
      var rad = parseFloat($('#llm-rad', body).value) || 3.0;
      var btn = ev.currentTarget;
      ctx.busy(btn, true);
      ctx.call('geo_nearby', { lat: pt.lat, lon: pt.lon, radiusKm: rad }).then(function (d) {
        ctx.busy(btn, false);
        var mapPts = [{ lat: pt.lat, lon: pt.lon, label: pt.label || 'Origin', color: '#e63946' }];
        (d.towers || []).forEach(function (t) { mapPts.push({ lat: t.latitude, lon: t.longitude, label: t.cgiKey, sub: t.operator + ' · ' + t.distanceKm + ' km', color: '#19ffb6' }); });
        (d.policeStations || []).forEach(function (s) { mapPts.push({ lat: s.latitude, lon: s.longitude, label: s.stationName, sub: s.distanceKm + ' km', color: '#3a9cff' }); });
        (d.tollPlazas || []).forEach(function (tp) { mapPts.push({ lat: tp.latitude, lon: tp.longitude, label: tp.plazaName, sub: tp.distanceKm + ' km', color: '#f2a93a' }); });
        var geoErrs = (d.errors || []).map(function (e) { return (e.section || '?') + ': ' + (e.error || 'failed'); });
        out.innerHTML = (geoErrs.length ? '<div class="alert alert-warning">Some layers failed to load, so zero counts may be incomplete: ' + esc(geoErrs.join('; ')) + '</div>' : '') +
          ((d.skipped && d.skipped.length) ? '<div class="alert alert-info">Skipped (not permitted): ' + esc(d.skipped.join(', ')) + '</div>' : '') +
          '<div class="card"><h2>Nearby Within ' + d.radiusKm + ' km</h2><div class="rp-map" id="llm-map"></div>' +
          TRN_TOOLS.statTiles([['Cell Towers', (d.towers || []).length], ['Police Stations', (d.policeStations || []).length], ['Toll Plazas', (d.tollPlazas || []).length]]) +
          ((d.towers || []).length ? '<h3>Nearest Cell Towers</h3><div class="table-wrap scroll"><table><thead><tr><th>CGI</th><th>Operator</th><th>Dist (km)</th><th>Address</th></tr></thead><tbody>' +
            d.towers.map(function (t) { return '<tr><td class="mono">' + esc(t.cgiKey) + '</td><td>' + esc(t.operator) + '</td><td>' + t.distanceKm + '</td><td>' + esc(t.address) + '</td></tr>'; }).join('') + '</tbody></table></div>' : '') +
          '</div>';
        plotPointsOnMap($('#llm-map', out), mapPts);
      }, function (e) { ctx.busy(btn, false); ctx.fail(e); });
    });
  });

  // ---- Sugam Route Analyzer (/sugam)
  TRN_TOOLS.registerRenderer('sugam', function (body, out) {
    var ctx = TRN_TOOLS.ctx();
    body.innerHTML =
      '<div class="field"><label for="sug-in">Waypoints CSV (lat, lon, ISO timestamp, label — one per line)</label>' +
        '<textarea id="sug-in" rows="5" placeholder="lat, lon, YYYY-MM-DDTHH:MM:SS, waypoint label"></textarea></div>' +
      '<button class="btn btn-primary" id="sug-go" type="button">Analyze Route Feasibility</button>';
    $('#sug-go', body).addEventListener('click', function () {
      var tbl = TRN_TELECOM.parseDelimited('lat,lon,time,label\n' + $('#sug-in', body).value.trim());
      var wps = tbl.rows.map(function (r, idx) {
        return { lat: parseFloat(r.lat), lon: parseFloat(r.lon), time: r.time || '', label: r.label || ('WP #' + (idx + 1)) };
      }).filter(function (w) { return isFinite(w.lat) && isFinite(w.lon); });
      if (wps.length < 2) return ctx.toast('Enter at least 2 valid waypoints.', 'error');
      var res = TRN_GEONET.analyzeRoute(wps);
      out.innerHTML = '<div class="card"><h2>Route Analysis (' + res.totalKm.toFixed(2) + ' km · ' + res.impossibleCount + ' Speed Flags)</h2>' +
        '<div class="rp-map" id="sug-map"></div>' +
        '<div class="table-wrap" style="margin-top:12px"><table><thead><tr><th>From</th><th>To</th><th>Distance</th><th>Elapsed</th><th>Speed</th><th>Status</th></tr></thead><tbody>' +
        res.legs.map(function (l) {
          var badge = l.flag === 'OK' ? '<span class="tag good">Feasible</span>' : '<span class="tag bad">' + esc(l.flag) + '</span>';
          return '<tr><td>' + esc(l.from) + '</td><td>' + esc(l.to) + '</td><td>' + l.km.toFixed(2) + ' km</td><td>' + (l.hours != null ? l.hours.toFixed(2) + ' h' : '—') + '</td><td>' + (l.speedKmh != null ? l.speedKmh.toFixed(1) + ' km/h' : '—') + '</td><td>' + badge + '</td></tr>';
        }).join('') + '</tbody></table></div></div>';
      plotPointsOnMap($('#sug-map', out), wps);
    });
  });

  // ---- Toll Plaza Directory (/tollplaza)
  TRN_TOOLS.registerRenderer('tollplaza', function (body, out) {
    var ctx = TRN_TOOLS.ctx();
    body.innerHTML =
      '<div class="grid-2">' +
        '<div class="field"><label for="tol-q">Plaza Name / NH Highway / Code</label><input id="tol-q" type="text" placeholder="Plaza name, NH number or code"></div>' +
        '<div class="field"><label for="tol-st">State (optional)</label><input id="tol-st" type="text" placeholder="State name"></div>' +
      '</div><button class="btn btn-primary" id="tol-go" type="button">Search Toll Plazas</button>';
    $('#tol-go', body).addEventListener('click', function (ev) {
      var q = $('#tol-q', body).value.trim(), st = $('#tol-st', body).value.trim();
      var btn = ev.currentTarget;
      ctx.busy(btn, true);
      ctx.call('lookup_many', { query: q || st, targets: [{ apiId: 'TOLL_PLAZA', fn: 'adminTestLookup', args: [q, st], label: 'Toll Plazas' }] })
        .then(function (res) {
          ctx.busy(btn, false);
          var rows = (res.results && res.results[0] && res.results[0].result && res.results[0].result.results) || [];
          out.innerHTML = '<div class="card"><h2>Toll Plazas (' + rows.length + ')</h2><div class="table-wrap scroll"><table><thead><tr><th>Plaza</th><th>Highway</th><th>District / State</th><th>Coordinates</th></tr></thead><tbody>' +
            rows.map(function (r) {
              return '<tr><td>' + esc(r.plazaName) + '</td><td>' + esc(r.highway || '—') + '</td><td>' + esc([r.district, r.state].filter(Boolean).join(', ')) + '</td><td class="mono small">' + (r.latitude != null ? r.latitude + ', ' + r.longitude : '—') + '</td></tr>';
            }).join('') + '</tbody></table></div></div>';
        }, function (e) { ctx.busy(btn, false); ctx.fail(e); });
    });
  });

  // ---- Nodal Officers Directory (/nodal) & PS Directory (/ps)
  TRN_TOOLS.registerRenderer('nodal', function (body, out) {
    var ctx = TRN_TOOLS.ctx();
    body.innerHTML =
      '<div class="grid-2">' +
        '<div class="field"><label for="ndl-q">Organization / Circle / Email</label><input id="ndl-q" type="text" placeholder="Operator, bank, UPI app or circle"></div>' +
        '<div class="field"><label for="ndl-cat">Category</label><select id="ndl-cat"><option value="">All</option><option value="TELECOM">Telecom</option><option value="BANK">Bank</option><option value="UPI">UPI / Payment</option><option value="SOCIAL">Social Media</option><option value="ISP">ISP</option></select></div>' +
      '</div><button class="btn btn-primary" id="ndl-go" type="button">Search Nodal Officers</button>';
    $('#ndl-go', body).addEventListener('click', function (ev) {
      var q = $('#ndl-q', body).value.trim(), cat = $('#ndl-cat', body).value;
      var btn = ev.currentTarget;
      ctx.busy(btn, true);
      ctx.call('lookup_many', { query: q || cat || 'ALL', targets: [{ apiId: 'NODAL', fn: 'adminTestLookup', args: [q, cat], label: 'Nodal Officers' }] })
        .then(function (res) {
          ctx.busy(btn, false);
          var rows = (res.results && res.results[0] && res.results[0].result && res.results[0].result.results) || [];
          out.innerHTML = '<div class="card"><h2>Nodal Officers (' + rows.length + ')</h2><div class="table-wrap scroll"><table><thead><tr><th>Category</th><th>Organization</th><th>Circle</th><th>Officer</th><th>Email / Phone</th></tr></thead><tbody>' +
            rows.map(function (r) {
              return '<tr><td><span class="tag">' + esc(r.category) + '</span></td><td>' + esc(r.orgName) + '</td><td>' + esc(r.circle || '—') + '</td><td>' + esc([r.officerName, r.designation].filter(Boolean).join(' · ') || '—') + '</td><td class="mono small">' + esc([r.email, r.phone].filter(Boolean).join(' · ') || '—') + '</td></tr>';
            }).join('') + '</tbody></table></div></div>';
        }, function (e) { ctx.busy(btn, false); ctx.fail(e); });
    });
  });

  TRN_TOOLS.registerRenderer('ps', function (body, out) {
    var ctx = TRN_TOOLS.ctx();
    body.innerHTML =
      '<div class="grid-2">' +
        '<div class="field"><label for="ps-q">Police Station / District / Phone</label><input id="ps-q" type="text" placeholder="Station name, district or PIN"></div>' +
        '<div class="field"><label for="ps-st">State (optional)</label><input id="ps-st" type="text" placeholder="State name"></div>' +
      '</div><button class="btn btn-primary" id="ps-go" type="button">Search Police Stations</button>';
    $('#ps-go', body).addEventListener('click', function (ev) {
      var q = $('#ps-q', body).value.trim(), st = $('#ps-st', body).value.trim();
      var btn = ev.currentTarget;
      ctx.busy(btn, true);
      ctx.call('lookup_many', { query: q || st, targets: [{ apiId: 'POLICE_STATION', fn: 'adminTestLookup', args: [q, st], label: 'Police Stations' }] })
        .then(function (res) {
          ctx.busy(btn, false);
          var rows = (res.results && res.results[0] && res.results[0].result && res.results[0].result.results) || [];
          out.innerHTML = '<div class="card"><h2>Police Stations (' + rows.length + ')</h2><div class="table-wrap scroll"><table><thead><tr><th>Station</th><th>District / State</th><th>Phone</th><th>Email</th></tr></thead><tbody>' +
            rows.map(function (r) {
              return '<tr><td>' + esc(r.stationName) + '</td><td>' + esc([r.district, r.state].filter(Boolean).join(', ') || '—') + '</td><td class="mono">' + esc(r.phone || '—') + '</td><td class="mono small">' + esc(r.email || '—') + '</td></tr>';
            }).join('') + '</tbody></table></div></div>';
        }, function (e) { ctx.busy(btn, false); ctx.fail(e); });
    });
  });

  // ---- P3: Paperwork, Validators, Field Utilities & Officer Directory ----
  TRN_TOOLS.registerTools([
    { key: 'lea_templates', cat: 'utilities', code: 'LEA', name: 'LEA Legal Requisition Builder', desc: 'Generate BNSS Sec 94 / Bank Freeze / IPDR / Sec 63 BSA notices auto-filled with your officer profile.' },
    { key: 'hash_value', cat: 'utilities', code: 'HASH', name: 'File Hash & Sec 63 BSA Cert', desc: 'Compute SHA-256, SHA-512, SHA-1 & MD5 locally in browser (zero upload) with audit-logged certificate.' },
    { key: 'cctv_time', cat: 'location', code: 'CCTV', name: 'CCTV DVR Clock Offset', desc: 'Compute DVR/NVR clock drift vs IST and convert incident timestamps to exact DVR footage windows.' },
    { key: 'aadhaar', cat: 'suspect', code: 'UID', name: 'Aadhaar Verhoeff Validator', desc: 'Verify 12-digit Aadhaar Verhoeff checksum offline and run local SDR / OSINT cross-reference.' },
    { key: 'sampark', cat: 'utilities', code: 'VCF', name: 'Sampark Bulk vCard Builder', desc: 'Convert pasted phone lists or CDR contacts into standard .vcf (vCard 3.0) files.' },
    { key: 'caf', cat: 'telecom', code: 'CAF', name: 'CAF Reply Summarizer', desc: 'Extract subscriber KYC fields from operator CAF replies and cross-verify against local SDR.' },
    { key: 'ceir', cat: 'suspect', code: 'CEIR', name: 'Stolen IMEI Watchlist & Trace', desc: 'Track stolen IMEIs in your per-officer watchlist, check Luhn/TAC & scan SDR keys.' },
    { key: 'officers', cat: 'utilities', code: 'DIR', name: 'Officer & Batchmates Directory', desc: 'Search verified officers by name, station, district or state.' }
  ]);

  // ---- LEA Templates
  TRN_TOOLS.registerRenderer('lea_templates', function (body, out) {
    var ctx = TRN_TOOLS.ctx();
    var u = (ctx.user && ctx.user()) || {};
    body.innerHTML =
      '<div class="grid-2">' +
        '<div class="field"><label for="lea-kind">Notice Template</label><select id="lea-kind">' +
          '<option value="TELECOM_CDR">BNSS Sec 94 — Telecom CAF / CDR / Tower</option>' +
          '<option value="BANK_FREEZE">BNSS Sec 94 & 106 — Bank Freeze & KYC</option>' +
          '<option value="ISP_IPDR">BNSS Sec 94 — ISP IPDR & NAT Log</option>' +
          '<option value="BSA_63">Sec 63 BSA (65B) — Electronic Evidence Certificate</option>' +
        '</select></div>' +
        '<div class="field"><label for="lea-case">Case / FIR Reference</label><input id="lea-case" type="text" placeholder="Crime No / Year / Police Station"></div>' +
        '<div class="field"><label for="lea-org">Recipient Organization</label><input id="lea-org" type="text" placeholder="Telecom / Bank / ISP Nodal Desk"></div>' +
        '<div class="field"><label for="lea-email">Recipient Email (optional)</label><input id="lea-email" type="email" placeholder="nodal@organization.domain"></div>' +
        '<div class="field"><label for="lea-period">Target Period</label><input id="lea-period" type="text" placeholder="YYYY-MM-DD to YYYY-MM-DD"></div>' +
        '<div class="field"><label for="lea-officer">Officer Name &amp; Rank</label><input id="lea-officer" type="text" value="' + esc([u.name, u.designation].filter(Boolean).join(', ')) + '"></div>' +
      '</div>' +
      '<div class="field"><label for="lea-targets">Target Identifiers / Details</label><textarea id="lea-targets" rows="4" placeholder="10-digit mobile numbers, IMEIs, Account/IFSCs, or IP+Port+IST timestamps"></textarea></div>' +
      '<button class="btn btn-primary" id="lea-gen" type="button">Generate Requisition Draft</button>';

    $('#lea-gen', body).addEventListener('click', function () {
      var text = TRN_UTILS.buildLeaNotice({
        kind: $('#lea-kind', body).value,
        caseRef: $('#lea-case', body).value.trim(),
        recipientOrg: $('#lea-org', body).value.trim(),
        recipientEmail: $('#lea-email', body).value.trim(),
        period: $('#lea-period', body).value.trim(),
        targets: $('#lea-targets', body).value.trim(),
        officerName: u.name || $('#lea-officer', body).value.trim(),
        officerDesignation: u.designation || '',
        station: u.station || '',
        district: u.district || '',
        officerPhone: u.phone || ''
      });
      out.innerHTML =
        '<div class="card">' +
          '<div class="row" style="margin-bottom:10px"><h2 style="margin:0">Generated Draft</h2><span class="spacer"></span>' +
            '<button class="btn btn-sm" id="lea-copy" type="button">Copy Text</button>' +
            '<button class="btn btn-sm btn-primary" id="lea-print" type="button">Download .txt</button>' +
          '</div>' +
          '<pre class="share-preview" id="lea-pre">' + esc(text) + '</pre>' +
        '</div>';
      $('#lea-copy', out).addEventListener('click', function () {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(text).then(function () { ctx.toast('Copied requisition draft.', 'success'); });
        }
        ctx.call('audit_share', { query: $('#lea-case', body).value.trim() || 'LEA_TEMPLATE', sources: 'LEA_TEMPLATES', format: 'copy', caseRef: $('#lea-case', body).value.trim() }).catch(function () {});
      });
      $('#lea-print', out).addEventListener('click', function () {
        var blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
        var a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = 'LEA_Requisition_' + ($('#lea-kind', body).value) + '.txt';
        a.click();
      });
    });
  });

  // ---- Hash Generator (/hash-value)
  TRN_TOOLS.registerRenderer('hash_value', function (body, out) {
    var ctx = TRN_TOOLS.ctx();
    body.innerHTML =
      '<div class="alert alert-info">Files are hashed locally in your browser using WebCrypto + MD5. No file bytes leave your device.</div>' +
      '<label class="dropzone"><input type="file" id="hash-file" class="hidden">Select any evidence file (image, video, PDF, CSV, ZIP) to compute hashes</label>' +
      '<div class="field"><label for="hash-case">Case / FIR Ref (optional, for Sec 63 BSA certificate)</label><input id="hash-case" type="text" placeholder="Case / FIR reference"></div>';

    $('#hash-file', body).addEventListener('change', function (e) {
      var f = e.target.files && e.target.files[0];
      if (!f) return;
      out.innerHTML = '<div class="card"><p class="muted"><span class="spinner"></span> Hashing ' + esc(f.name) + ' (' + TRN_TOOLS.fmtBytes(f.size) + ')…</p></div>';
      f.arrayBuffer().then(function (buf) {
        var u8 = new Uint8Array(buf);
        var md5 = TRN_UTILS.md5Hex(u8);
        return Promise.all([
          crypto.subtle.digest('SHA-256', buf),
          crypto.subtle.digest('SHA-512', buf),
          crypto.subtle.digest('SHA-1', buf)
        ]).then(function (digs) {
          function toHex(ab) {
            return Array.prototype.map.call(new Uint8Array(ab), function (b) { return ('0' + b.toString(16)).slice(-2); }).join('');
          }
          var sha256 = toHex(digs[0]), sha512 = toHex(digs[1]), sha1 = toHex(digs[2]);
          var u = (ctx.user && ctx.user()) || {};
          var caseRef = $('#hash-case', body).value.trim();
          var cert = TRN_UTILS.buildLeaNotice({
            kind: 'BSA_63',
            caseRef: caseRef,
            officerName: u.name || '',
            officerDesignation: u.designation || '',
            station: u.station || '',
            targets: 'File: ' + f.name + '\nSize: ' + f.size + ' bytes\nSHA-256: ' + sha256 + '\nMD5: ' + md5 + '\nComputed: ' + new Date().toISOString()
          });
          out.innerHTML = '<div class="card"><h2>Cryptographic File Hashes</h2>' +
            '<div class="kv">' +
              '<div class="k">File</div><div class="v">' + esc(f.name) + ' (' + TRN_TOOLS.fmtBytes(f.size) + ')</div>' +
              '<div class="k">SHA-256</div><div class="v mono" style="word-break:break-all">' + sha256 + '</div>' +
              '<div class="k">SHA-512</div><div class="v mono small" style="word-break:break-all">' + sha512 + '</div>' +
              '<div class="k">SHA-1</div><div class="v mono">' + sha1 + '</div>' +
              '<div class="k">MD5</div><div class="v mono">' + md5 + '</div>' +
            '</div>' +
            '<h3 style="margin-top:12px">Sec 63 BSA Hash Certificate</h3>' +
            '<pre class="share-preview">' + esc(cert) + '</pre></div>';
          ctx.call('audit_share', { query: f.name + ' sha256:' + sha256.slice(0, 16), sources: 'HASH_VALUE', format: 'hash_cert', caseRef: caseRef }).catch(function () {});
        });
      }).catch(ctx.fail);
    });
  });

  // ---- CCTV Time Calculator (/cctv-time)
  TRN_TOOLS.registerRenderer('cctv_time', function (body, out) {
    var ctx = TRN_TOOLS.ctx();
    var nowStr = new Date(Date.now() + 19800000).toISOString().slice(0, 19);
    body.innerHTML =
      '<div class="grid-2">' +
        '<div class="field"><label for="cc-act">Reference Actual IST Time</label><input id="cc-act" type="text" value="' + nowStr + '" placeholder="YYYY-MM-DDTHH:MM:SS"></div>' +
        '<div class="field"><label for="cc-dvr">Observed DVR Clock Time (at same instant)</label><input id="cc-dvr" type="text" value="' + nowStr + '" placeholder="YYYY-MM-DDTHH:MM:SS"></div>' +
        '<div class="field"><label for="cc-target">Target Timestamp to Convert</label><input id="cc-target" type="text" value="' + nowStr + '" placeholder="YYYY-MM-DDTHH:MM:SS"></div>' +
        '<div class="field"><label for="cc-dir">Direction</label><select id="cc-dir"><option value="toDvr">Actual IST -> DVR Footage Seek Time</option><option value="toActual">DVR Timestamp -> Actual IST Time</option></select></div>' +
      '</div><button class="btn btn-primary" id="cc-go" type="button">Calculate Drift &amp; Convert</button>';

    $('#cc-go', body).addEventListener('click', function () {
      var off = TRN_UTILS.computeCctvOffset($('#cc-act', body).value.trim(), $('#cc-dvr', body).value.trim());
      if (!off) return ctx.toast('Use valid YYYY-MM-DDTHH:MM:SS timestamps.', 'error');
      var toDvr = $('#cc-dir', body).value === 'toDvr';
      var res = TRN_UTILS.convertCctvTimestamp($('#cc-target', body).value.trim(), off.offsetSec, toDvr);
      if (!res) return ctx.toast('Invalid target timestamp.', 'error');
      out.innerHTML = '<div class="card"><h2>CCTV Clock Conversion</h2>' +
        TRN_TOOLS.statTiles([['Measured Offset', off.label], [toDvr ? 'DVR Seek Time' : 'Actual IST Time', res]]) + '</div>';
    });
  });

  // ---- Aadhaar Validator (/aadhaar)
  TRN_TOOLS.registerRenderer('aadhaar', function (body, out) {
    var ctx = TRN_TOOLS.ctx();
    body.innerHTML =
      '<div class="search-box"><input id="uid-in" type="search" placeholder="12-digit Aadhaar number"><button class="btn btn-primary" id="uid-val" type="button">Validate Checksum</button><button class="btn" id="uid-sdr" type="button">Local SDR + OSINT Lookup</button></div>';
    $('#uid-val', body).addEventListener('click', function () {
      var res = TRN_UTILS.verifyAadhaar($('#uid-in', body).value);
      out.innerHTML = '<div class="card"><h2>Verhoeff Validation</h2>' +
        '<div class="alert ' + (res.valid ? 'alert-success' : 'alert-danger') + '">' + esc(res.reason) + (res.formatted ? ' (' + esc(res.formatted) + ')' : '') + '</div></div>';
    });
    $('#uid-sdr', body).addEventListener('click', function (ev) {
      var res = TRN_UTILS.verifyAadhaar($('#uid-in', body).value);
      if (!res.valid) return ctx.toast(res.reason, 'error');
      var btn = ev.currentTarget;
      ctx.busy(btn, true);
      ctx.call('lookup_many', {
        query: res.digits,
        targets: [
          { apiId: 'SDR', fn: 'adminTestKeysLookup', args: ['AADHAAR', res.digits, '', ''], label: 'SDR Aadhaar' },
          { apiId: 'OSINT', fn: 'adminTestAadhaarLookup', args: [res.digits], label: 'OSINT Aadhaar' }
        ]
      }).then(function (r) {
        ctx.busy(btn, false);
        var m = TRN.buildReport(res.digits, r.results || [], ctx.catalog(), '');
        out.innerHTML = '<div class="card report">' + TRN.reportBodyHtml(m) + '</div>';
        TRN_TOOLS.wirePivots(out);
      }, function (e) { ctx.busy(btn, false); ctx.fail(e); });
    });
  });

  // ---- Sampark Bulk vCard (/sampark)
  TRN_TOOLS.registerRenderer('sampark', function (body, out) {
    var ctx = TRN_TOOLS.ctx();
    body.innerHTML =
      '<div class="field"><label for="vcf-in">Contacts (Name, Phone, Org, Note — one per line)</label>' +
        '<textarea id="vcf-in" rows="6" placeholder="Name, 10-digit mobile, Organization, Note"></textarea></div>' +
      '<button class="btn btn-primary" id="vcf-go" type="button">Build &amp; Preview .vcf</button>';
    $('#vcf-go', body).addEventListener('click', function () {
      var contacts = TRN_UTILS.parseContactsInput($('#vcf-in', body).value);
      if (!contacts.length) return ctx.toast('No valid phone entries parsed.', 'error');
      var vcf = TRN_UTILS.buildVcards(contacts);
      out.innerHTML = '<div class="card"><div class="row" style="margin-bottom:10px"><h2 style="margin:0">' + contacts.length + ' vCard(s) Ready</h2><span class="spacer"></span>' +
        '<button class="btn btn-sm btn-primary" id="vcf-dl" type="button">Download contacts.vcf</button></div>' +
        '<pre class="share-preview">' + esc(vcf.slice(0, 4000)) + '</pre></div>';
      $('#vcf-dl', out).addEventListener('click', function () {
        var blob = new Blob([vcf], { type: 'text/vcard;charset=utf-8' });
        var a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = 'trinetra_contacts.vcf';
        a.click();
      });
    });
  });

  // ---- CAF Reply Summarizer (/caf)
  TRN_TOOLS.registerRenderer('caf', function (body, out) {
    var ctx = TRN_TOOLS.ctx();
    body.innerHTML =
      '<div class="field"><label for="caf-in">Paste Telecom CAF / Nodal KYC Reply Text</label>' +
        '<textarea id="caf-in" rows="6" placeholder="Paste Key: Value lines from CAF reply…"></textarea></div>' +
      '<button class="btn btn-primary" id="caf-go" type="button">Summarize &amp; Cross-Check SDR</button>';
    $('#caf-go', body).addEventListener('click', function (ev) {
      var parsed = TRN_UTILS.parseCafText($('#caf-in', body).value);
      var keys = Object.keys(parsed.fields);
      if (!keys.length && !parsed.phones.length) return ctx.toast('No Key: Value fields or mobile numbers found.', 'error');
      var html = '<div class="card"><h2>CAF Summary</h2><div class="kv">' +
        keys.map(function (k) { return '<div class="k">' + esc(k) + '</div><div class="v">' + esc(parsed.fields[k]) + '</div>'; }).join('') +
        '</div></div>';
      if (parsed.phones.length) {
        var btn = ev.currentTarget;
        ctx.busy(btn, true);
        ctx.call('lookup_many', {
          query: parsed.phones[0],
          targets: [{ apiId: 'SDR', fn: 'adminTestCurrentOwner', args: [parsed.phones[0]], label: 'SDR Cross-Check' }]
        }).then(function (res) {
          ctx.busy(btn, false);
          var m = TRN.buildReport(parsed.phones[0], res.results || [], ctx.catalog(), '');
          out.innerHTML = html + '<div class="card report">' + TRN.reportBodyHtml(m) + '</div>';
          TRN_TOOLS.wirePivots(out);
        }, function (e) { ctx.busy(btn, false); out.innerHTML = html; ctx.fail(e); });
      } else {
        out.innerHTML = html;
      }
    });
  });

  // ---- CEIR Local IMEI Watchlist (/ceir)
  // Saved IMEIs are normalized to 15 digits. Rows saved before that (14/16 digits) cannot be checked
  // until re-saved; a 15-digit IMEI that fails Luhn is flagged, not rejected.
  function watchLuhnTag(it) {
    var imei = String(it.imei || '');
    if (imei.length !== 15) return '<span class="tag warn" title="Saved before IMEI normalization: re-save to convert to 15 digits">Re-save</span>';
    return it.luhnValid ? '<span class="tag good">OK</span>' : '<span class="tag bad" title="15 digits but the Luhn check digit does not match">Luhn fail</span>';
  }

  TRN_TOOLS.registerRenderer('ceir', function (body, out) {
    var ctx = TRN_TOOLS.ctx();
    body.innerHTML =
      '<div class="grid-2">' +
        '<div class="field"><label for="ceir-imei">IMEI (15 digits; 14-digit IMEI / 16-digit IMEISV are converted on save) or TAC (8 digits, Check only)</label><input id="ceir-imei" type="text" placeholder="15-digit IMEI or 8-digit TAC"></div>' +
        '<div class="field"><label for="ceir-case">Case / FIR Ref</label><input id="ceir-case" type="text" placeholder="Crime No / Year"></div>' +
        '<div class="field"><label for="ceir-lbl">Device Label / Owner</label><input id="ceir-lbl" type="text" placeholder="Complainant handset label"></div>' +
        '<div class="field"><label for="ceir-st">Status</label><select id="ceir-st"><option value="WATCHING">WATCHING</option><option value="LOCATED">LOCATED</option><option value="CLOSED">CLOSED</option></select></div>' +
      '</div>' +
      '<div class="row"><button class="btn btn-primary" id="ceir-add" type="button">Add / Update Watchlist</button><button class="btn" id="ceir-chk" type="button">Validate Luhn &amp; TAC</button></div>';

    function loadList(lastCheck) {
      ctx.call('watchlist_list', {}).then(function (d) {
        var items = d.items || [];
        var checkHtml = '';
        if (lastCheck) {
          var dev = lastCheck.device;
          var devTxt = dev ? [dev.brand, dev.manufacturer, dev.deviceType, dev.os].filter(Boolean).join(' · ') : 'No TAC record found';
          checkHtml = '<div class="card"><h2>Check Result · ' + esc(lastCheck.imei) + '</h2>' +
            '<div class="kv">' +
              '<div class="k">Luhn Checksum</div><div class="v">' + (lastCheck.imei.length === 15 ? (lastCheck.luhnValid ? '<span class="tag good">Valid</span>' : '<span class="tag bad">Invalid</span>') : '<span class="tag">8-digit TAC</span>') + '</div>' +
              '<div class="k">Device (TAC)</div><div class="v">' + esc(devTxt) + '</div>' +
            '</div>' +
            ((lastCheck.skipped && lastCheck.skipped.length) ? '<div class="alert alert-warning" style="margin-top:8px">Skipped (not permitted): ' + esc(lastCheck.skipped.join(', ')) + '</div>' : '') +
            '</div>';
        }
        out.innerHTML = checkHtml + '<div class="card"><h2>Local IMEI Watchlist (' + items.length + ')</h2>' +
          (items.length ? '<div class="table-wrap"><table><thead><tr><th>IMEI</th><th>Luhn</th><th>Case</th><th>Label</th><th>Status</th><th>Last Checked</th><th>Action</th></tr></thead><tbody>' +
            items.map(function (it) {
              return '<tr><td class="mono">' + esc(it.imei) + '</td><td>' + watchLuhnTag(it) + '</td>' +
                '<td>' + esc(it.caseRef || '—') + '</td><td>' + esc(it.label || '—') + '</td><td><span class="tag">' + esc(it.status) + '</span></td><td class="small muted">' + esc(it.lastCheckedAt ? it.lastCheckedAt.slice(0, 19).replace('T', ' ') : '—') + '</td>' +
                '<td><button class="btn btn-sm" data-chk-imei="' + esc(it.imei) + '" type="button">Check</button> <button class="btn btn-sm btn-danger" data-del-imei="' + it.id + '" type="button">Remove</button></td></tr>';
            }).join('') + '</tbody></table></div>' : '<div class="empty">No watched IMEIs yet.</div>') +
          '</div>';
        $all('[data-chk-imei]', out).forEach(function (b) {
          b.addEventListener('click', function () {
            ctx.call('watchlist_check', { imei: b.dataset.chkImei }).then(function (r) {
              loadList(r);
            }, ctx.fail);
          });
        });
        $all('[data-del-imei]', out).forEach(function (b) {
          b.addEventListener('click', function () {
            ctx.call('watchlist_delete', { id: Number(b.dataset.delImei) }).then(function () { loadList(null); }, ctx.fail);
          });
        });
      }, ctx.fail);
    }

    $('#ceir-add', body).addEventListener('click', function (ev) {
      var imei = $('#ceir-imei', body).value.trim();
      var btn = ev.currentTarget;
      ctx.busy(btn, true);
      ctx.call('watchlist_upsert', {
        imei: imei,
        caseRef: $('#ceir-case', body).value.trim(),
        label: $('#ceir-lbl', body).value.trim(),
        status: $('#ceir-st', body).value,
        notes: ''
      }).then(function (r) {
        ctx.busy(btn, false);
        if (r && r.normalizedFrom) {
          ctx.toast('Saved as IMEI ' + r.imei + ' (check digit computed from ' + r.normalizedFrom + ').', 'success');
        } else if (r && r.luhnValid === false) {
          ctx.toast('Saved, but the IMEI fails the Luhn check: verify the digits.', 'error');
        } else {
          ctx.toast('Watchlist updated.', 'success');
        }
        loadList(null);
      }, function (e) { ctx.busy(btn, false); ctx.fail(e); });
    });

    $('#ceir-chk', body).addEventListener('click', function (ev) {
      var imei = $('#ceir-imei', body).value.trim();
      if (!imei) return ctx.toast('Enter a 15-digit IMEI or 8-digit TAC.', 'error');
      var btn = ev.currentTarget;
      ctx.busy(btn, true);
      ctx.call('watchlist_check', { imei: imei }).then(function (r) {
        ctx.busy(btn, false);
        loadList(r);
      }, function (e) { ctx.busy(btn, false); ctx.fail(e); });
    });

    loadList(null);
  });

  // ---- Officer & Batchmates Directory (/officers — strictly opt-in)
  TRN_TOOLS.registerRenderer('officers', function (body, out) {
    var ctx = TRN_TOOLS.ctx();
    body.innerHTML =
      '<div class="grid-2">' +
        '<div class="field"><label for="off-q">Name / Station / Rank</label><input id="off-q" type="text" placeholder="Officer name, station or rank"></div>' +
        '<div class="field"><label for="off-dist">District</label><input id="off-dist" type="text" placeholder="District name"></div>' +
      '</div>' +
      '<div class="row" style="margin-bottom:14px"><button class="btn btn-primary" id="off-go" type="button">Search Opt-In Directory</button></div>' +
      '<details class="adv" id="off-prof-box"><summary>My Directory Opt-In &amp; Privacy Settings</summary>' +
        '<div id="off-prof-inner" style="margin-top:10px">' +
          '<div class="grid-2">' +
            '<div class="field"><label for="op-state">State</label><input id="op-state" type="text" placeholder="State name"></div>' +
            '<div class="field"><label for="op-year">Joining Year</label><input id="op-year" type="number" placeholder="YYYY"></div>' +
          '</div>' +
          '<div class="row" style="margin-bottom:10px">' +
            '<label class="check" style="margin:0"><input type="checkbox" id="op-vis"><span>List me in the Officer Directory</span></label>' +
            '<label class="check" style="margin:0"><input type="checkbox" id="op-ph"><span>Share official phone</span></label>' +
            '<label class="check" style="margin:0"><input type="checkbox" id="op-em"><span>Share official email</span></label>' +
          '</div>' +
          '<button class="btn btn-sm btn-primary" id="op-save" type="button">Save Visibility Preferences</button>' +
        '</div>' +
      '</details>';

    ctx.call('directory_profile_get', {}).then(function (p) {
      $('#op-vis', body).checked = !!p.directoryVisible;
      $('#op-ph', body).checked = !!p.sharePhone;
      $('#op-em', body).checked = !!p.shareEmail;
      $('#op-state', body).value = p.state || '';
      $('#op-year', body).value = p.joiningYear || '';
    }).catch(function () {});

    $('#op-save', body).addEventListener('click', function (ev) {
      var yrRaw = $('#op-year', body).value.trim();
      var btn = ev.currentTarget;
      ctx.busy(btn, true);
      ctx.call('directory_profile_set', {
        directoryVisible: $('#op-vis', body).checked,
        sharePhone: $('#op-ph', body).checked,
        shareEmail: $('#op-em', body).checked,
        state: $('#op-state', body).value.trim(),
        joiningYear: yrRaw ? parseInt(yrRaw, 10) : null
      }).then(function () { ctx.busy(btn, false); ctx.toast('Directory preferences saved.', 'success'); }, function (e) { ctx.busy(btn, false); ctx.fail(e); });
    });

    $('#off-go', body).addEventListener('click', function (ev) {
      var q = $('#off-q', body).value.trim();
      var dist = $('#off-dist', body).value.trim();
      if (!q && !dist) return ctx.toast('Enter a name/station/rank query or a district.', 'error');
      var btn = ev.currentTarget;
      ctx.busy(btn, true);
      ctx.call('officer_directory_search', { query: q, district: dist, state: '' })
        .then(function (d) {
          ctx.busy(btn, false);
          var list = d.officers || [];
          out.innerHTML = '<div class="card"><h2>Opted-In Officers (' + list.length + ')</h2>' +
            (list.length ? '<div class="table-wrap scroll"><table>' +
              '<thead><tr><th>Name &amp; Rank</th><th>Station</th><th>District / State</th><th>Phone</th><th>Email</th></tr></thead><tbody>' +
              list.map(function (o) {
                return '<tr><td><b>' + esc(o.name) + '</b> <span class="tag">' + esc(o.designation) + '</span></td><td>' + esc(o.station) + '</td><td>' + esc([o.district, o.state].filter(Boolean).join(', ')) + '</td><td class="mono">' + esc(o.phone || '—') + '</td><td class="mono small">' + esc(o.email || '—') + '</td></tr>';
              }).join('') + '</tbody></table></div>' : '<div class="empty">No opted-in officers matched this search.</div>') +
            '</div>';
        }, function (e) { ctx.busy(btn, false); ctx.fail(e); });
    });
  });
})();


