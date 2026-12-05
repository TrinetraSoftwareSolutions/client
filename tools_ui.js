/* Trinetra Client Console — Investigation Tools Workbench UI */
var TRN_TOOLS = (function () {
  'use strict';

  var ctx = null;
  var ui = {
    activeKey: null,
    category: 'all',
    filter: '',
    pins: [],
    pinsLoaded: false,
    toolOpenedAt: 0,
    cdrFiles: [],
    cdrEnrich: null,
    ipdrData: null,
    ipdrEnrich: null,
    mniData: null,
    tspData: null,
    imeiData: null
  };

  var CATEGORIES = [
    { id: 'all', label: 'All Tools' },
    { id: 'pinned', label: '★ Pinned' },
    { id: 'telecom', label: 'Telecom & CDR' },
    { id: 'finance', label: 'Financial Trail' },
    { id: 'internet', label: 'Internet & Forensics' },
    { id: 'location', label: 'Location & Transit' },
    { id: 'suspect', label: 'Suspect & Graph' },
    { id: 'utilities', label: 'Paperwork & Utilities' }
  ];

  var REGISTRY = [
    { key: 'mni', cat: 'suspect', code: 'MNI', name: '360° Mobile Investigation', desc: 'Fan-out across SDR holders, family, associates, hotlists, POS, OSINT, circle, crime & interactive link graph.' },
    { key: 'cdr2', cat: 'telecom', code: 'CDR', name: 'CDR & Tower Dump Analyzer', desc: 'Client-side CDR/Tower-Dump analysis, common-number intersection, night/IMEI patterns & PostgreSQL enrichment.' },
    { key: 'ipdr', cat: 'telecom', code: 'IPDR', name: 'IPDR Session Analyzer', desc: 'Parse IPDR CSV/TSV sessions in-browser and enrich destination/NAT IPs and MSISDNs from local PostgreSQL.' },
    { key: 'tsp', cat: 'telecom', code: 'TSP', name: 'Bulk TSP / Circle / MNP', desc: 'Bulk carrier, home circle and SDR-observed porting status for up to 200 mobile numbers (no external portals).' },
    { key: 'imei', cat: 'telecom', code: 'IMEI', name: 'Bulk IMEI & Luhn Validator', desc: 'Validate 15-digit IMEIs with ISO Luhn check-digit verification and enrich TAC device models.' },
    { key: 'cell', cat: 'telecom', code: 'CELL', name: 'Multi-Tower Cell Decoder', desc: 'Decode single or comma-separated CGIs (Airtel/Jio/Vi/BSNL) with sector azimuths on Leaflet map.' },
    { key: 'sms', cat: 'telecom', code: 'SMS', name: 'SMS DLT Header Intel', desc: 'Decode telecom DLT SMS sender headers to registered entity, category and circle.' },
    { key: 'lbs', cat: 'location', code: 'LBS', name: 'LBS Replies Mapper', desc: 'Switch to Trinetra LBS operator-reply parser and tower/azimuth mapper.' }
  ];

  function $(sel, root) { return (root || document).querySelector(sel); }
  function $all(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }
  function esc(s) {
    return typeof TRN !== 'undefined' && TRN.esc
      ? TRN.esc(s)
      : String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
          return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
        });
  }

  function init(appCtx) {
    ctx = appCtx;
  }

  function registerTools(extraList) {
    (extraList || []).forEach(function (t) {
      if (!REGISTRY.some(function (x) { return x.key === t.key; })) {
        REGISTRY.push(t);
      }
    });
  }

  function openTool(key, prefill) {
    ui.activeKey = key;
    if (prefill && key === 'mni') {
      ui.mniPrefill = String(prefill);
    }
    if (ctx && ctx.render) ctx.render();
  }

  function wirePivots(root) {
    $all('[data-pivot-phone]', root).forEach(function (el) {
      el.addEventListener('click', function () {
        var ph = el.getAttribute('data-pivot-phone') || el.dataset.pivotPhone;
        if (ph && ctx && ctx.pivotPhone) ctx.pivotPhone(ph);
      });
    });
    $all('[data-open-mni]', root).forEach(function (el) {
      el.addEventListener('click', function () {
        var ph = el.getAttribute('data-open-mni');
        if (ph) {
          ui.activeKey = 'mni';
          ui.mniPrefill = ph;
          render($('#main'));
          var btn = $('#mni-run-btn');
          if (btn) btn.click();
        }
      });
    });
  }

  function fmtBytes(b) {
    var n = Number(b || 0);
    if (n < 1024) return n + ' B';
    if (n < 1048576) return (n / 1024).toFixed(1) + ' KB';
    return (n / 1048576).toFixed(2) + ' MB';
  }

  function fmtDur(sec) {
    var s = Math.max(0, Number(sec || 0));
    var h = Math.floor(s / 3600);
    var m = Math.floor((s % 3600) / 60);
    var r = s % 60;
    return (h ? h + 'h ' : '') + (m ? m + 'm ' : '') + r + 's';
  }

  function statTiles(items) {
    return '<div class="stat-grid">' + items.map(function (it) {
      return '<div class="stat-tile"><div class="st-k">' + esc(it[0]) + '</div><div class="st-v">' + esc(it[1]) + '</div></div>';
    }).join('') + '</div>';
  }

  function render(main) {
    if (!main) return;
    if (!ui.pinsLoaded && ctx && ctx.call) {
      ui.pinsLoaded = true;
      ctx.call('tool_pins_list', {}).then(function (d) {
        ui.pins = (d && d.pins) || [];
        if (ui.activeKey === null) render(main);
      }).catch(function () {});
    }
    if (ui.activeKey === 'lbs' && ctx && ctx.switchTab) {
      ui.activeKey = null;
      ctx.switchTab('lbs');
      return;
    }
    if (ui.activeKey) {
      renderActiveTool(main);
      return;
    }

    var q = ui.filter.trim().toLowerCase();
    var filtered = REGISTRY.filter(function (t) {
      var isPinned = ui.pins.indexOf(t.key) !== -1;
      var inCat = ui.category === 'all' || (ui.category === 'pinned' ? isPinned : t.cat === ui.category);
      var inQ = !q || t.name.toLowerCase().indexOf(q) !== -1 || t.desc.toLowerCase().indexOf(q) !== -1 || t.code.toLowerCase().indexOf(q) !== -1;
      return inCat && inQ;
    }).sort(function (a, b) {
      var pa = ui.pins.indexOf(a.key) !== -1 ? 0 : 1;
      var pb = ui.pins.indexOf(b.key) !== -1 ? 0 : 1;
      return pa - pb;
    });

    main.innerHTML =
      '<div class="card">' +
        '<div class="row" style="margin-bottom:10px">' +
          '<h2 style="margin:0">Investigation Workbench (' + REGISTRY.length + ' Tools)</h2>' +
          '<span class="spacer"></span>' +
          '<input id="tool-filter" type="search" placeholder="Filter tools by name or purpose…" value="' + esc(ui.filter) + '" style="max-width:280px">' +
        '</div>' +
        '<div class="chips" id="tool-cats">' +
          CATEGORIES.map(function (c) {
            return '<button type="button" class="chip' + (ui.category === c.id ? ' on' : '') + '" data-cat="' + c.id + '">' + esc(c.label) + '</button>';
          }).join('') +
        '</div>' +
        '<div class="tools-grid">' +
          (filtered.length ? filtered.map(function (t) {
            var isPin = ui.pins.indexOf(t.key) !== -1;
            return '<div class="tool-card" data-tool="' + esc(t.key) + '" role="button" tabindex="0">' +
              '<div class="tc-head"><span class="tc-code">' + esc(t.code) + '</span><span class="tc-name">' + esc(t.name) + '</span><span class="spacer"></span>' +
              '<button type="button" class="btn btn-sm btn-ghost" data-pin="' + esc(t.key) + '" title="' + (isPin ? 'Unpin' : 'Pin') + '" style="padding:0 6px;height:24px;color:' + (isPin ? 'var(--select)' : 'var(--text-3)') + '">' + (isPin ? '★' : '☆') + '</button></div>' +
              '<div class="tc-desc">' + esc(t.desc) + '</div>' +
            '</div>';
          }).join('') : '<div class="empty">No tools match your filter.</div>') +
        '</div>' +
      '</div>';

    $('#tool-filter', main).addEventListener('input', function (e) {
      ui.filter = e.target.value;
      render(main);
      var inp = $('#tool-filter', main);
      if (inp) { inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length); }
    });
    $all('[data-cat]', main).forEach(function (b) {
      b.addEventListener('click', function () { ui.category = b.dataset.cat; render(main); });
    });
    $all('[data-pin]', main).forEach(function (b) {
      b.addEventListener('click', function (ev) {
        ev.stopPropagation();
        var k = b.dataset.pin;
        var nextPin = ui.pins.indexOf(k) === -1;
        if (nextPin) ui.pins.push(k); else ui.pins = ui.pins.filter(function (x) { return x !== k; });
        render(main);
        if (ctx && ctx.call) {
          ctx.call('tool_pin_toggle', { toolKey: k, pinned: nextPin }).then(function (d) {
            if (d && Array.isArray(d.pins)) ui.pins = d.pins;
          }).catch(function () {});
        }
      });
    });
    $all('[data-tool]', main).forEach(function (b) {
      b.addEventListener('click', function () {
        ui.activeKey = b.dataset.tool;
        ui.toolOpenedAt = Date.now();
        render(main);
      });
    });
  }

  function renderActiveTool(main) {
    var meta = REGISTRY.filter(function (t) { return t.key === ui.activeKey; })[0] || { name: ui.activeKey, code: 'TOOL', desc: '' };
    main.innerHTML =
      '<div class="card">' +
        '<div class="row" style="margin-bottom:10px">' +
          '<button class="btn btn-sm" id="tool-back" type="button">← All Tools</button>' +
          '<span class="tag mint">' + esc(meta.code) + '</span>' +
          '<h1 style="margin:0;font-size:18px">' + esc(meta.name) + '</h1>' +
        '</div>' +
        '<p class="small muted" style="margin-top:0">' + esc(meta.desc) + '</p>' +
        '<div id="tool-body"></div>' +
      '</div>' +
      '<div id="tool-out"></div>';

    $('#tool-back', main).addEventListener('click', function () {
      var prevKey = ui.activeKey;
      var elapsed = ui.toolOpenedAt ? Math.min(300, Math.round((Date.now() - ui.toolOpenedAt) / 1000)) : 0;
      if (prevKey && ctx && ctx.call) {
        ctx.call('telemetry_flush', { toolKey: prevKey, activeSeconds: elapsed, runs: 1 }).catch(function () {});
      }
      ui.activeKey = null;
      ui.toolOpenedAt = 0;
      render(main);
    });

    var body = $('#tool-body', main);
    var out = $('#tool-out', main);

    if (ui.activeKey === 'mni') renderMni(body, out);
    else if (ui.activeKey === 'cdr2') renderCdr(body, out);
    else if (ui.activeKey === 'ipdr') renderIpdr(body, out);
    else if (ui.activeKey === 'tsp') renderTsp(body, out);
    else if (ui.activeKey === 'imei') renderImei(body, out);
    else if (ui.activeKey === 'cell') renderCellTool(body, out);
    else if (ui.activeKey === 'sms') renderSmsTool(body, out);
    else if (ui.customRenderers && ui.customRenderers[ui.activeKey]) {
      ui.customRenderers[ui.activeKey](body, out);
    } else {
      body.innerHTML = '<div class="empty">Tool module ready.</div>';
    }
  }

  // Section errors (server could not query a dataset) and skipped (not permitted) APIs for the
  // bulk enrichment tools. Errors mean "unknown", never "no match".
  function enrichNoticeHtml(d) {
    if (!d) return '';
    var html = '';
    var errs = Array.isArray(d.errors) ? d.errors : [];
    if (errs.length) {
      html += '<div class="alert alert-warning">Some lookups failed, so blank cells may be unknown rather than no match: ' +
        esc(errs.map(function (e) { return (e.section || '?') + ': ' + (e.error || 'failed'); }).join('; ')) + '</div>';
    }
    var sk = Array.isArray(d.skipped) ? d.skipped : [];
    if (sk.length) {
      html += '<div class="alert alert-info">Skipped (not permitted for your account): ' + esc(sk.join(', ')) + '</div>';
    }
    return html;
  }

  // ---- MNI (360° Mobile Number Investigation)
  function renderMni(body, out) {
    var pre = ui.mniPrefill || (ui.mniData && ui.mniData.phone) || '';
    body.innerHTML =
      '<div class="search-box">' +
        '<input id="mni-phone" type="search" placeholder="10-digit mobile number" value="' + esc(pre) + '">' +
        '<button class="btn btn-primary" id="mni-run-btn" type="button">Run 360° MNI</button>' +
      '</div>' +
      '<div class="case-row"><input id="mni-case" type="text" placeholder="Case / FIR reference (for audit log)"></div>';

    $('#mni-run-btn', body).addEventListener('click', function (ev) {
      var ph = $('#mni-phone', body).value.trim();
      var caseRef = $('#mni-case', body).value.trim();
      if (!ph) return ctx.toast('Enter a 10-digit mobile number.', 'error');
      var btn = ev.currentTarget;
      ctx.busy(btn, true);
      ctx.call('mni_investigate', { phone: ph, caseRef: caseRef }).then(function (data) {
        ctx.busy(btn, false);
        ui.mniData = data;
        paintMni(out, data);
      }, function (e) {
        ctx.busy(btn, false);
        ctx.fail(e);
      });
    });
    if (ui.mniData) paintMni(out, ui.mniData);
  }

  function paintMni(out, d) {
    var tenures = (d.sdr && Array.isArray(d.sdr.tenure)) ? d.sdr.tenure : [];
    var sp = (d.sdr && Array.isArray(d.sdr.samePerson)) ? d.sdr.samePerson : [];
    var fam = (d.sdr && Array.isArray(d.sdr.family)) ? d.sdr.family : [];
    var assoc = (d.sdr && Array.isArray(d.sdr.associates)) ? d.sdr.associates : [];
    var osint = (d.osint && Array.isArray(d.osint.results)) ? d.osint.results : [];
    var mniSum = TRN_TELECOM.mniSummary(d);
    var crimeHits = mniSum.crimeHits;

    var circObj = d.mobileCircle && d.mobileCircle.results ? Object.values(d.mobileCircle.results)[0] : null;
    var cur = tenures[0] || {};

    var html =
      '<div class="card">' +
        '<h2>360° Dossier · ' + esc(d.phone) + '</h2>' +
        statTiles([
          ['Holder Segments', tenures.length],
          ['Same-Person Alts', sp.length],
          ['Family Links', fam.length],
          ['Associates', assoc.length],
          ['OSINT Hits', osint.length],
          ['Crime Matches', crimeHits.length]
        ]) +
        '<div class="kv">' +
          '<div class="k">Current Subscriber</div><div class="v">' + esc(cur.subscriberName || '—') + (cur.operator ? ' <span class="tag info">' + esc(cur.operator) + '</span>' : '') + '</div>' +
          '<div class="k">Home Series</div><div class="v">' + esc(circObj ? (circObj.circle + ' · ' + circObj.operator) : '—') + '</div>' +
          '<div class="k">Chronology</div><div class="v">' + esc((cur.chronoStart || '—') + ' to ' + (cur.chronoEnd || '—')) + '</div>' +
          '<div class="k">ID / Guardian</div><div class="v">' + esc([cur.guardian, cur.uidNumber, cur.panNumber].filter(Boolean).join(' · ') || '—') + '</div>' +
        '</div>' +
      '</div>' +
      '<div class="card">' +
        '<h2>Interactive Entity Link Graph</h2>' +
        '<p class="small muted" style="margin-top:0">Click any phone node to pivot directly into Search.</p>' +
        '<div class="trn-graph-wrap">' + TRN_TELECOM.renderLinkGraphSvg(d.graph) + '</div>' +
      '</div>';

    if (sp.length || fam.length || assoc.length) {
      var relRows = [];
      sp.forEach(function (x) { relRows.push(['Alternate (' + (x.tier || 'Alt') + ')', x.otherPhone, x.otherName || '', x.basis || '']); });
      fam.forEach(function (x) { relRows.push(['Family (' + (x.relation || '') + ')', x.otherPhone, x.otherName || '', x.basis || '']); });
      assoc.forEach(function (x) { relRows.push([x.category || 'Associate', x.altPhone, x.altName || '', x.basis || '']); });
      html += '<div class="card"><h2>Linked Numbers</h2><div class="table-wrap"><table><thead><tr><th>Link Type</th><th>Number</th><th>Name</th><th>Basis</th></tr></thead><tbody>' +
        relRows.map(function (r) {
          return '<tr><td><span class="tag">' + esc(r[0]) + '</span></td><td><button type="button" class="linkish mono" data-pivot-phone="' + esc(r[1]) + '">' + esc(r[1]) + '</button></td><td>' + esc(r[2]) + '</td><td class="small muted">' + esc(r[3]) + '</td></tr>';
        }).join('') +
        '</tbody></table></div></div>';
    }

    if (crimeHits.length || mniSum.posCount) {
      html += '<div class="card"><h2>Crime &amp; POS Provenance</h2>' +
        (crimeHits.length ? '<p class="small"><b>Crime matches:</b> ' + mniSum.crimeLabels.map(function (l) { return esc(l); }).join('; ') + '</p>' : '') +
        (mniSum.posCount ? '<p class="small"><b>POS Master records:</b> ' + mniSum.posCount + ' match(es)</p>' : '') +
        '</div>';
    }
    if (mniSum.errors.length) {
      html = '<div class="alert alert-warning">Some sections could not be loaded (results below may be incomplete, not negative): ' +
        esc(mniSum.errors.join('; ')) + '</div>' + html;
    }

    out.innerHTML = html;
    wirePivots(out);
  }

  // ---- CDR 2.0 & Tower Dump Analyzer
  function renderCdr(body, out) {
    body.innerHTML =
      '<div class="alert alert-info">Privacy guarantee: CDR / Tower-Dump CSV/TSV files are parsed strictly in your browser and never uploaded. Only unique identifiers selected for enrichment query local PostgreSQL.</div>' +
      '<label class="dropzone"><input type="file" id="cdr-file" accept=".csv,.tsv,.txt" multiple class="hidden">Click to load 1 or more CDR / Tower-Dump CSV/TSV files (multi-file enables Common Number intersection)</label>' +
      '<textarea id="cdr-paste" rows="5" placeholder="Or paste delimited CDR / Tower-Dump rows here (headers + rows)…"></textarea>' +
      '<div class="case-row"><input id="cdr-case" type="text" placeholder="Case / FIR reference (for audit log)"></div>' +
      '<div class="row" style="margin-top:10px">' +
        '<button class="btn btn-primary" id="cdr-parse-btn" type="button">Analyze CDR</button>' +
        '<button class="btn" id="cdr-enrich-btn" type="button">Enrich Top Contacts / CGIs / IMEIs</button>' +
        '<button class="btn btn-ghost" id="cdr-clear-btn" type="button">Clear</button>' +
      '</div>';

    var fileInp = $('#cdr-file', body);
    fileInp.addEventListener('change', function (e) {
      var files = Array.prototype.slice.call(e.target.files || []);
      if (!files.length) return;
      Promise.all(files.map(function (f) {
        return f.text().then(function (txt) {
          var res = TRN_TELECOM.parseCdr(txt);
          res.name = f.name;
          return res;
        });
      })).then(function (parsed) {
        ui.cdrFiles = ui.cdrFiles.concat(parsed.filter(function (p) { return !p.error; }));
        ui.cdrEnrich = null;
        if (parsed.some(function (p) { return p.error; })) {
          ctx.toast('Some files had no recognizable CDR rows.', 'error');
        }
        paintCdr(out);
      });
    });

    $('#cdr-parse-btn', body).addEventListener('click', function () {
      var txt = $('#cdr-paste', body).value.trim();
      if (!txt) return ctx.toast('Paste CDR text or select a CSV/TSV file.', 'error');
      var res = TRN_TELECOM.parseCdr(txt);
      if (res.error) return ctx.toast(res.error, 'error');
      res.name = 'Pasted CDR #' + (ui.cdrFiles.length + 1);
      ui.cdrFiles.push(res);
      ui.cdrEnrich = null;
      paintCdr(out);
    });

    $('#cdr-clear-btn', body).addEventListener('click', function () {
      ui.cdrFiles = [];
      ui.cdrEnrich = null;
      out.innerHTML = '';
    });

    $('#cdr-enrich-btn', body).addEventListener('click', function (ev) {
      if (!ui.cdrFiles.length) return ctx.toast('Analyze at least one CDR first.', 'error');
      var phones = [], cgis = [], imeis = [];
      ui.cdrFiles.forEach(function (f) {
        f.topContacts.slice(0, 40).forEach(function (c) {
          var p = TRN_TELECOM.normPhone10(c.number);
          if (p && phones.indexOf(p) === -1) phones.push(p);
        });
        f.topTowers.slice(0, 40).forEach(function (t) {
          if (t.cgi && cgis.indexOf(t.cgi) === -1) cgis.push(t.cgi);
        });
        f.imeis.slice(0, 20).forEach(function (im) {
          if (im.imei && imeis.indexOf(im.imei) === -1) imeis.push(im.imei);
        });
      });
      var btn = ev.currentTarget;
      ctx.busy(btn, true);
      ctx.call('cdr_enrich', {
        phones: phones.slice(0, 100),
        cgis: cgis.slice(0, 100),
        imeis: imeis.slice(0, 100),
        caseRef: $('#cdr-case', body).value.trim()
      }).then(function (data) {
        ctx.busy(btn, false);
        ui.cdrEnrich = data;
        paintCdr(out);
      }, function (e) {
        ctx.busy(btn, false);
        ctx.fail(e);
      });
    });

    if (ui.cdrFiles.length) paintCdr(out);
  }

  function paintCdr(out) {
    if (!ui.cdrFiles.length) { out.innerHTML = ''; return; }
    var en = ui.cdrEnrich || { phones: {}, cells: {}, imeis: {} };
    var common = ui.cdrFiles.length > 1 ? TRN_TELECOM.findCommonNumbers(ui.cdrFiles) : [];
    var html = enrichNoticeHtml(ui.cdrEnrich);

    if (common.length) {
      html += '<div class="card priority"><h2>Common Numbers Across ' + ui.cdrFiles.length + ' Files (' + common.length + ')</h2>' +
        '<div class="table-wrap"><table><thead><tr><th>Number</th><th>Files Matched</th><th>Total Calls</th><th>Subscriber (SDR)</th></tr></thead><tbody>' +
        common.slice(0, 50).map(function (c) {
          var pInfo = en.phones && en.phones[TRN_TELECOM.normPhone10(c.number)];
          var sub = pInfo && pInfo.sdr ? (pInfo.sdr.name + ' (' + (pInfo.sdr.operator || '') + ')') : (pInfo && pInfo.homeCircle ? pInfo.homeCircle : '—');
          return '<tr><td><button type="button" class="linkish mono" data-pivot-phone="' + esc(c.number) + '">' + esc(c.number) + '</button></td><td>' + esc(c.files.join(', ')) + '</td><td>' + c.totalCalls + '</td><td>' + esc(sub) + '</td></tr>';
        }).join('') +
        '</tbody></table></div></div>';
    }

    ui.cdrFiles.forEach(function (f) {
      var s = f.summary;
      html += '<div class="card">' +
        '<h2>' + esc(f.name) + '</h2>' +
        statTiles([
          ['Records', s.totalRecords],
          ['Unique Contacts', s.uniqueContacts],
          ['Unique Towers', s.uniqueTowers],
          ['Unique IMEIs', s.uniqueImeis],
          ['Day / Night', s.dayCalls + ' / ' + s.nightCalls],
          ['Total Duration', fmtDur(s.totalDurationSec)]
        ]) +
        '<p class="small muted">Window: ' + esc((s.firstSeen || '—') + ' to ' + (s.lastSeen || '—')) + '</p>' +
        '<h3>Top Frequent Contacts</h3>' +
        '<div class="table-wrap scroll"><table><thead><tr><th>Number</th><th>Calls</th><th>In / Out / SMS</th><th>Night</th><th>Duration</th><th>SDR / Circle</th></tr></thead><tbody>' +
        f.topContacts.slice(0, 50).map(function (c) {
          var pInfo = en.phones && en.phones[TRN_TELECOM.normPhone10(c.number)];
          var sub = pInfo && pInfo.sdr ? (pInfo.sdr.name + ' · ' + (pInfo.sdr.operator || '')) : (pInfo && pInfo.homeCircle ? (pInfo.homeCircle + ' · ' + pInfo.homeOperator) : '—');
          return '<tr><td><button type="button" class="linkish mono" data-pivot-phone="' + esc(c.number) + '">' + esc(c.number) + '</button> ' +
            '<button type="button" class="btn btn-sm btn-ghost" data-open-mni="' + esc(c.number) + '" title="360° MNI">360°</button></td>' +
            '<td>' + c.count + '</td><td>' + c.incoming + ' / ' + c.outgoing + ' / ' + c.sms + '</td><td>' + c.night + '</td><td>' + fmtDur(c.durationSec) + '</td><td>' + esc(sub) + '</td></tr>';
        }).join('') +
        '</tbody></table></div>';

      if (f.topTowers.length) {
        html += '<h3 style="margin-top:14px">Top Cell Towers (' + f.topTowers.length + ')</h3>' +
          '<div class="table-wrap scroll"><table><thead><tr><th>CGI / Cell ID</th><th>Hits</th><th>Night</th><th>Location / Address</th></tr></thead><tbody>' +
          f.topTowers.slice(0, 30).map(function (t) {
            var cInfo = en.cells && en.cells[t.cgi];
            var hit = cInfo && cInfo.hits && cInfo.hits[0];
            var loc = hit ? ((hit.address || '') + (hit.latitude ? ' [' + hit.latitude + ', ' + hit.longitude + ']' : '')) : '—';
            return '<tr><td class="mono">' + esc(t.cgi) + '</td><td>' + t.count + '</td><td>' + t.night + '</td><td>' + esc(loc) + '</td></tr>';
          }).join('') +
          '</tbody></table></div>';
      }

      if (f.imeis.length) {
        html += '<h3 style="margin-top:14px">Handsets / IMEI Changes (' + f.imeis.length + ')</h3>' +
          '<div class="table-wrap"><table><thead><tr><th>IMEI</th><th>Luhn</th><th>Records</th><th>Device (TAC)</th><th>First / Last Seen</th></tr></thead><tbody>' +
          f.imeis.map(function (im) {
            var iInfo = en.imeis && en.imeis[im.imei];
            var dev = iInfo && iInfo.device ? [iInfo.device.brand, iInfo.device.manufacturer, iInfo.device.deviceType].filter(Boolean).join(' · ') : '—';
            var badge = im.luhnValid === true ? '<span class="tag good">Valid</span>' : (im.luhnValid === false ? '<span class="tag bad">Invalid</span>' : '<span class="tag">—</span>');
            return '<tr><td class="mono">' + esc(im.imei) + '</td><td>' + badge + '</td><td>' + im.count + '</td><td>' + esc(dev) + '</td><td class="small">' + esc((im.firstSeen || '') + ' → ' + (im.lastSeen || '')) + '</td></tr>';
          }).join('') +
          '</tbody></table></div>';
      }
      html += '</div>';
    });

    out.innerHTML = html;
    wirePivots(out);
  }

  // ---- IPDR Analyzer
  function renderIpdr(body, out) {
    body.innerHTML =
      '<div class="alert alert-info">IPDR logs stay strictly in your browser. Only unique IPs and MSISDNs are enriched via local PostgreSQL.</div>' +
      '<label class="dropzone"><input type="file" id="ipdr-file" accept=".csv,.tsv,.txt" class="hidden">Load IPDR CSV / TSV file</label>' +
      '<textarea id="ipdr-paste" rows="5" placeholder="Or paste IPDR delimited text here…"></textarea>' +
      '<div class="case-row"><input id="ipdr-case" type="text" placeholder="Case / FIR reference (for audit log)"></div>' +
      '<div class="row" style="margin-top:10px">' +
        '<button class="btn btn-primary" id="ipdr-parse-btn" type="button">Analyze IPDR</button>' +
        '<button class="btn" id="ipdr-enrich-btn" type="button">Enrich IPs &amp; MSISDNs</button>' +
      '</div>';

    $('#ipdr-file', body).addEventListener('change', function (e) {
      var f = e.target.files && e.target.files[0];
      if (!f) return;
      f.text().then(function (txt) {
        var res = TRN_TELECOM.parseIpdr(txt);
        if (res.error) return ctx.toast(res.error, 'error');
        ui.ipdrData = res;
        ui.ipdrEnrich = null;
        paintIpdr(out);
      });
    });

    $('#ipdr-parse-btn', body).addEventListener('click', function () {
      var txt = $('#ipdr-paste', body).value.trim();
      if (!txt) return ctx.toast('Paste or upload an IPDR file.', 'error');
      var res = TRN_TELECOM.parseIpdr(txt);
      if (res.error) return ctx.toast(res.error, 'error');
      ui.ipdrData = res;
      ui.ipdrEnrich = null;
      paintIpdr(out);
    });

    $('#ipdr-enrich-btn', body).addEventListener('click', function (ev) {
      if (!ui.ipdrData) return ctx.toast('Analyze an IPDR file first.', 'error');
      var ips = ui.ipdrData.topIps.slice(0, 100).map(function (x) { return x.ip; });
      var phones = ui.ipdrData.uniquePhones.slice(0, 100);
      var btn = ev.currentTarget;
      ctx.busy(btn, true);
      ctx.call('ipdr_enrich', { ips: ips, phones: phones, caseRef: $('#ipdr-case', body).value.trim() }).then(function (data) {
        ctx.busy(btn, false);
        ui.ipdrEnrich = data;
        paintIpdr(out);
      }, function (e) {
        ctx.busy(btn, false);
        ctx.fail(e);
      });
    });

    if (ui.ipdrData) paintIpdr(out);
  }

  function paintIpdr(out) {
    var d = ui.ipdrData;
    if (!d) { out.innerHTML = ''; return; }
    var en = ui.ipdrEnrich || { ips: {}, phones: {} };
    var html = enrichNoticeHtml(ui.ipdrEnrich) + '<div class="card">' +
      '<h2>IPDR Session Summary</h2>' +
      statTiles([
        ['Sessions', d.summary.totalSessions],
        ['Unique IPs', d.summary.uniqueIps],
        ['Unique MSISDNs', d.summary.uniquePhones],
        ['Total Volume', fmtBytes(d.summary.totalBytes)]
      ]) +
      '<h3>Top Destination / Public IPs</h3>' +
      '<div class="table-wrap scroll"><table><thead><tr><th>IP</th><th>Sessions</th><th>Ports</th><th>Data</th><th>Org / App / Domain</th></tr></thead><tbody>' +
      d.topIps.slice(0, 50).map(function (x) {
        var inf = en.ips && en.ips[x.ip];
        var meta = inf ? [inf.org, inf.app, inf.domain, inf.orgType].filter(Boolean).join(' · ') : '—';
        return '<tr><td class="mono">' + esc(x.ip) + '</td><td>' + x.sessions + '</td><td class="mono small">' + esc(x.ports.slice(0, 6).join(', ')) + '</td><td>' + fmtBytes(x.bytes) + '</td><td>' + esc(meta) + '</td></tr>';
      }).join('') +
      '</tbody></table></div></div>';
    out.innerHTML = html;
  }

  // ---- Bulk TSP / Circle / MNP
  function renderTsp(body, out) {
    body.innerHTML =
      '<div class="field"><label for="tsp-input">Mobile numbers (comma, space or newline separated — up to 200)</label>' +
        '<textarea id="tsp-input" rows="5" placeholder="10-digit mobile numbers separated by commas or newlines"></textarea></div>' +
      '<div class="case-row"><input id="tsp-case" type="text" placeholder="Case / FIR reference (for audit log)"></div>' +
      '<button class="btn btn-primary" id="tsp-btn" type="button">Lookup Carriers &amp; Circles</button>';

    $('#tsp-btn', body).addEventListener('click', function (ev) {
      var nums = TRN_TELECOM.parseBulkTokens($('#tsp-input', body).value);
      if (!nums.length) return ctx.toast('Enter at least one mobile number.', 'error');
      var btn = ev.currentTarget;
      ctx.busy(btn, true);
      ctx.call('tsp_bulk', { numbers: nums.slice(0, 200), caseRef: $('#tsp-case', body).value.trim() }).then(function (data) {
        ctx.busy(btn, false);
        ui.tspData = data;
        paintTsp(out, data);
      }, function (e) {
        ctx.busy(btn, false);
        ctx.fail(e);
      });
    });
    if (ui.tspData) paintTsp(out, ui.tspData);
  }

  function paintTsp(out, d) {
    var rows = d.results || [];
    out.innerHTML = enrichNoticeHtml(d) + '<div class="card"><h2>TSP / Circle Results (' + rows.length + ')</h2>' +
      '<div class="table-wrap scroll"><table><thead><tr><th>Mobile</th><th>Home Circle</th><th>Original Operator</th><th>Observed (SDR)</th><th>Ported?</th><th>Latest Holder</th></tr></thead><tbody>' +
      rows.map(function (r) {
        var holder = r.sdrLatest && r.sdrLatest.subscriberName ? r.sdrLatest.subscriberName : '—';
        var portBadge = r.portedFlag ? '<span class="tag warn">Ported</span>' : '<span class="tag good">Same</span>';
        return '<tr><td><button type="button" class="linkish mono" data-pivot-phone="' + esc(r.phone) + '">' + esc(r.phone) + '</button></td>' +
          '<td>' + esc(r.homeCircle || '—') + '</td><td>' + esc(r.originalOperator || '—') + '</td><td>' + esc(r.observedOperator || '—') + '</td><td>' + portBadge + '</td><td>' + esc(holder) + '</td></tr>';
      }).join('') +
      '</tbody></table></div></div>';
    wirePivots(out);
  }

  // ---- Bulk IMEI
  function renderImei(body, out) {
    body.innerHTML =
      '<div class="field"><label for="imei-input">IMEIs or 8-digit TACs (up to 100)</label>' +
        '<textarea id="imei-input" rows="4" placeholder="15-digit IMEIs or 8-digit TACs separated by commas or newlines"></textarea></div>' +
      '<button class="btn btn-primary" id="imei-btn" type="button">Validate &amp; Lookup TACs</button>';

    $('#imei-btn', body).addEventListener('click', function (ev) {
      var list = TRN_TELECOM.parseBulkTokens($('#imei-input', body).value);
      if (!list.length) return ctx.toast('Enter at least one IMEI or TAC.', 'error');
      var btn = ev.currentTarget;
      ctx.busy(btn, true);
      ctx.call('lookup_many', {
        query: 'Bulk IMEI (' + list.length + ')',
        targets: [{ apiId: 'IMEI', fn: 'adminBulkLookup', args: [list.slice(0, 100)], label: 'Bulk IMEI' }]
      }).then(function (res) {
        ctx.busy(btn, false);
        var item = (res.results || [])[0];
        if (!item || !item.ok) return ctx.toast((item && item.error) || 'IMEI lookup failed.', 'error');
        ui.imeiData = item.result;
        paintImei(out, ui.imeiData);
      }, function (e) {
        ctx.busy(btn, false);
        ctx.fail(e);
      });
    });
    if (ui.imeiData) paintImei(out, ui.imeiData);
  }

  function paintImei(out, d) {
    var rows = d.results || [];
    out.innerHTML = '<div class="card"><h2>IMEI Validation &amp; Device Models (' + rows.length + ')</h2>' +
      '<div class="table-wrap scroll"><table><thead><tr><th>Input</th><th>TAC</th><th>Luhn</th><th>Brand</th><th>Manufacturer</th><th>Type / OS</th></tr></thead><tbody>' +
      rows.map(function (r) {
        var dev = r.device || {};
        var luhn = r.luhnValid === true ? '<span class="tag good">Valid</span>' : (r.luhnValid === false ? '<span class="tag bad">Invalid</span>' : '<span class="tag">8-digit TAC</span>');
        return '<tr><td class="mono">' + esc(r.input) + '</td><td class="mono">' + esc(r.tac || '—') + '</td><td>' + luhn + '</td><td>' + esc(dev.brand || '—') + '</td><td>' + esc(dev.manufacturer || '—') + '</td><td>' + esc([dev.deviceType, dev.os].filter(Boolean).join(' · ') || '—') + '</td></tr>';
      }).join('') +
      '</tbody></table></div></div>';
  }

  // ---- Multi-Tower Cell ID Decoder
  function renderCellTool(body, out) {
    body.innerHTML =
      '<div class="grid-2">' +
        '<div class="field"><label for="cell-circle">Circle (optional)</label><input id="cell-circle" type="text" placeholder="Circle name"></div>' +
        '<div class="field"><label for="cell-op">Operator (optional)</label><input id="cell-op" type="text" placeholder="AIRTEL / JIO / VI / BSNL"></div>' +
      '</div>' +
      '<div class="field"><label for="cell-cgis">Cell IDs / CGIs (comma or newline separated)</label>' +
        '<textarea id="cell-cgis" rows="3" placeholder="MCC-MNC-LAC-CELL (e.g. 404-19-LAC-CELL)"></textarea></div>' +
      '<button class="btn btn-primary" id="cell-btn" type="button">Decode &amp; Map Towers</button>';

    $('#cell-btn', body).addEventListener('click', function (ev) {
      var cgis = TRN_TELECOM.parseBulkTokens($('#cell-cgis', body).value);
      if (!cgis.length) return ctx.toast('Enter at least one CGI / Cell ID.', 'error');
      var circle = $('#cell-circle', body).value.trim();
      var op = $('#cell-op', body).value.trim();
      var btn = ev.currentTarget;
      ctx.busy(btn, true);
      ctx.call('lookup_many', {
        query: cgis.join(','),
        targets: [{ apiId: 'CELL_ID', fn: 'adminTestLookup', args: [circle, op, cgis.join(',')], label: 'Cell tower' }]
      }).then(function (res) {
        ctx.busy(btn, false);
        var m = TRN.buildReport(cgis.join(', '), res.results || [], ctx.catalog(), '');
        out.innerHTML = '<div class="card report">' + TRN.reportBodyHtml(m) + '</div>';
        if (ctx.initMaps) ctx.initMaps(out);
      }, function (e) {
        ctx.busy(btn, false);
        ctx.fail(e);
      });
    });
  }

  // ---- SMS Header Quick Tool
  function renderSmsTool(body, out) {
    body.innerHTML =
      '<div class="search-box">' +
        '<input id="sms-hdr" type="search" placeholder="2-letter prefix + 6-char sender ID (e.g. XX-BANKID)">' +
        '<button class="btn btn-primary" id="sms-btn" type="button">Lookup Header</button>' +
      '</div>';
    $('#sms-btn', body).addEventListener('click', function (ev) {
      var h = $('#sms-hdr', body).value.trim();
      if (!h) return ctx.toast('Enter an SMS sender header.', 'error');
      var btn = ev.currentTarget;
      ctx.busy(btn, true);
      ctx.call('lookup_many', {
        query: h,
        targets: [{ apiId: 'SMS_HEADER', fn: 'adminTestLookup', args: [h], label: 'SMS sender' }]
      }).then(function (res) {
        ctx.busy(btn, false);
        var m = TRN.buildReport(h, res.results || [], ctx.catalog(), '');
        out.innerHTML = '<div class="card report">' + TRN.reportBodyHtml(m) + '</div>';
      }, function (e) {
        ctx.busy(btn, false);
        ctx.fail(e);
      });
    });
  }

  return {
    init: init,
    registerTools: registerTools,
    registerRenderer: function (key, fn) {
      ui.customRenderers = ui.customRenderers || {};
      ui.customRenderers[key] = fn;
    },
    openTool: openTool,
    render: render,
    statTiles: statTiles,
    wirePivots: wirePivots,
    fmtBytes: fmtBytes,
    fmtDur: fmtDur,
    esc: esc,
    ctx: function () { return ctx; }
  };
})();
