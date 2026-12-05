/**
 * TRN_CASES: the Client's Cases workspace. Cases, accused and CDR analysis, kept in this browser (TRN_CASESTORE).
 *
 * Case -> Accused (photo, category, own numbers / IMEIs) -> CDR files (assigned to an accused or kept at case level)
 * -> reports (TRN_CDR) for one accused, the case level, the whole case, one file, or several accused compared.
 * CDR rows never leave the browser. The only server calls are: cdr_enrich (the officer presses "Look up names &
 * towers": up to 100 numbers / cells / IMEIs, audited like every lookup) and export_pdf (issues the report ID and
 * audit row; it receives a label and the case reference, never the report contents).
 */
var TRN_CASES = (function () {
  'use strict';
  var ctx = null;
  var CATEGORIES = ['Main accused', 'Associate', 'Victim', 'Witness', 'Unknown'];
  var OFFENCES = ['', 'Murder', 'NDPS', 'POCSO', 'Kidnapping', 'Cheating', 'Cyber crime', 'Robbery', 'Theft', 'Dacoity', 'Other'];
  var ui = {
    view: 'list', caseId: null,
    data: null,            // { case, accused, files }
    scope: { kind: 'case' }, // case | caselevel | accused | file | compare
    compare: {},           // accusedId -> true (or 'file:<id>')
    report: 'summary', sort: null, filter: '', shown: 200,
    result: null, recs: null, enrich: null
  };

  function $(s, r) { return (r || document).querySelector(s); }
  function $all(s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function fmtN(n) { return Number(n || 0).toLocaleString('en-IN'); }
  function officerKey() { var u = ctx.user && ctx.user(); return (u && (u.clientCode || u.email)) || 'local'; }
  function fail(e) { ctx.toast(e && e.message || String(e), 'error'); }
  function initials(n) { return String(n || '?').split(/\s+/).filter(Boolean).slice(0, 2).map(function (w) { return w[0].toUpperCase(); }).join('') || '?'; }

  function init(c) { ctx = c; }

  // ------------------------------------------------------------------------------------------------ entry
  function render(main) {
    main.innerHTML = '<div class="card"><p class="muted small">Opening your cases…</p></div>';
    TRN_CASESTORE.open(officerKey()).then(function () {
      TRN_CASESTORE.persist();
      if (ui.view === 'case' && ui.caseId) return openCase(main, ui.caseId);
      return renderList(main);
    }).catch(function (e) { main.innerHTML = '<div class="card"><div class="alert alert-danger">' + esc(e.message) + '</div></div>'; });
  }

  // ------------------------------------------------------------------------------------------------ list
  function renderList(main) {
    ui.view = 'list'; ui.caseId = null; ui.data = null;
    return TRN_CASESTORE.listCases().then(function (cases) {
      main.innerHTML =
        '<div class="card">' +
          '<div class="row"><h2 style="margin:0">Your cases</h2><span class="spacer"></span>' +
            '<label class="btn btn-sm" for="cs-import">Import backup</label><input type="file" id="cs-import" accept=".trncase,.gz,.json" class="hidden">' +
            '<button class="btn btn-primary btn-sm" type="button" id="cs-new">New case</button></div>' +
          '<p class="small muted" style="margin:8px 0 14px">Cases, accused and CDR files stay in this browser on this PC. They are never uploaded. ' +
            'Use <b>Backup</b> in a case to keep a copy or move it to another PC.</p>' +
          (cases.length
            ? '<div class="table-wrap"><table class="board"><thead><tr><th>Updated</th><th>Case</th><th>Crime no.</th><th>Station</th><th>Offence</th></tr></thead><tbody>' +
              cases.map(function (c) {
                return '<tr tabindex="0" data-case="' + esc(c.id) + '" style="cursor:pointer">' + timeCell(c.updated) +
                  '<td><b>' + esc(c.name) + '</b></td><td class="mono">' + esc(c.crimeNo || '') + '</td><td>' + esc(c.station || '') + '</td><td>' + esc(c.offence || '') + '</td></tr>';
              }).join('') + '</tbody></table></div>'
            : '<div class="empty">No cases yet. Press <b>New case</b>, add the accused, then add their CDR files.</div>') +
        '</div>';
      $('#cs-new').addEventListener('click', function () { caseForm(null, function (c) { openCase(main, c.id); }); });
      $('#cs-import').addEventListener('change', function (e) {
        var f = e.target.files[0]; if (!f) return;
        TRN_CASESTORE.importCase(f).then(function (c) { ctx.toast('Imported case “' + c.name + '”.', 'success'); renderList(main); }, fail);
      });
      $all('[data-case]', main).forEach(function (tr) {
        function go() { openCase(main, tr.dataset.case); }
        tr.addEventListener('click', go);
        tr.addEventListener('keydown', function (e) { if (e.key === 'Enter') go(); });
      });
    });
  }
  function timeCell(ms) {
    var d = new Date(ms || 0), p = function (n) { return n < 10 ? '0' + n : n; };
    return '<td class="t">' + p(d.getHours()) + ':' + p(d.getMinutes()) + '<div class="tiny muted" style="font:400 12px var(--font);margin-top:4px">' +
      d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short' }) + '</div></td>';
  }

  // ------------------------------------------------------------------------------------------------ forms
  function toLocalInput(ms) { if (!ms) return ''; return new Date(ms).toISOString().slice(0, 16); }
  function fromLocalInput(v) { if (!v) return 0; var m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(v); return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]) : 0; }
  function caseForm(c, done) {
    c = c || {};
    var bd = ctx.modal(c.id ? 'Edit case' : 'New case',
      '<div class="field"><label for="cf-name">Case name</label><input id="cf-name" type="text" value="' + esc(c.name || '') + '" placeholder="Short name officers will recognise"></div>' +
      '<div class="grid2" style="gap:0 14px">' +
        '<div class="field"><label for="cf-crime">Crime / FIR no.</label><input id="cf-crime" type="text" value="' + esc(c.crimeNo || '') + '" placeholder="Number / year"></div>' +
        '<div class="field"><label for="cf-station">Police station</label><input id="cf-station" type="text" value="' + esc(c.station || '') + '"></div>' +
        '<div class="field"><label for="cf-io">Investigating officer</label><input id="cf-io" type="text" value="' + esc(c.io || '') + '"></div>' +
        '<div class="field"><label for="cf-off">Offence</label><select id="cf-off">' + OFFENCES.map(function (o) { return '<option' + (o === (c.offence || '') ? ' selected' : '') + '>' + esc(o) + '</option>'; }).join('') + '</select></div>' +
        '<div class="field"><label for="cf-from">Offence window from</label><input id="cf-from" type="datetime-local" value="' + toLocalInput(c.from) + '"></div>' +
        '<div class="field"><label for="cf-to">Offence window to</label><input id="cf-to" type="datetime-local" value="' + toLocalInput(c.to) + '"></div>' +
      '</div>' +
      '<div class="field"><label for="cf-notes">Notes</label><textarea id="cf-notes" rows="3">' + esc(c.notes || '') + '</textarea></div>',
      [{ label: 'Cancel', cls: 'btn-ghost', onClick: ctx.closeModal },
       { label: c.id ? 'Save' : 'Create case', cls: 'btn-primary', onClick: function () {
         var name = $('#cf-name', bd).value.trim();
         if (!name) { ctx.toast('Give the case a name.', 'error'); return; }
         c.name = name; c.crimeNo = $('#cf-crime', bd).value.trim(); c.station = $('#cf-station', bd).value.trim();
         c.io = $('#cf-io', bd).value.trim(); c.offence = $('#cf-off', bd).value; c.notes = $('#cf-notes', bd).value.trim();
         c.from = fromLocalInput($('#cf-from', bd).value); c.to = fromLocalInput($('#cf-to', bd).value);
         TRN_CASESTORE.saveCase(c).then(function (x) { ctx.closeModal(); done(x); }, fail);
       } }]);
    setTimeout(function () { var i = $('#cf-name', bd); if (i) i.focus(); }, 30);
  }
  function splitList(v, phone) {
    return String(v || '').split(/[\s,;]+/).map(function (x) { return phone ? TRN_CDR.normalizePhone(x) : x.replace(/\D/g, ''); }).filter(function (x) { return x && x.length >= 8; })
      .filter(function (x, i, a) { return a.indexOf(x) === i; });
  }
  function accusedForm(a, done) {
    a = a || { caseId: ui.caseId, category: 'Main accused', phones: [], imeis: [] };
    var photo = a.photo || '';
    var bd = ctx.modal(a.id ? 'Edit accused' : 'Add accused',
      '<div class="row" style="align-items:flex-start;gap:16px">' +
        '<label class="acc-photo" for="af-photo" title="Photo">' + (photo ? '<img src="' + esc(photo) + '" alt="">' : '<span>' + esc(initials(a.name)) + '</span>') + '</label>' +
        '<input id="af-photo" type="file" accept="image/*" class="hidden">' +
        '<div style="flex:1;min-width:220px">' +
          '<div class="field"><label for="af-name">Name</label><input id="af-name" type="text" value="' + esc(a.name || '') + '" placeholder="As in the FIR"></div>' +
          '<div class="field"><label for="af-cat">Role in the case</label><select id="af-cat">' + CATEGORIES.map(function (o) { return '<option' + (o === a.category ? ' selected' : '') + '>' + esc(o) + '</option>'; }).join('') + '</select></div>' +
        '</div></div>' +
      '<div class="field"><label for="af-alias">Alias / nickname</label><input id="af-alias" type="text" value="' + esc(a.alias || '') + '"></div>' +
      '<div class="field"><label for="af-phones">Mobile numbers</label><textarea id="af-phones" rows="2" placeholder="10-digit numbers, separated by commas or new lines">' + esc((a.phones || []).join(', ')) + '</textarea>' +
        '<div class="hint">A CDR whose target number is listed here is assigned to this person automatically, and the number shows as this name in every report.</div></div>' +
      '<div class="field"><label for="af-imeis">IMEIs</label><textarea id="af-imeis" rows="2" placeholder="15-digit IMEIs">' + esc((a.imeis || []).join(', ')) + '</textarea></div>' +
      '<div class="field"><label for="af-addr">Address</label><input id="af-addr" type="text" value="' + esc(a.address || '') + '"></div>' +
      '<div class="field"><label for="af-notes">Notes</label><textarea id="af-notes" rows="2">' + esc(a.notes || '') + '</textarea></div>',
      [{ label: 'Cancel', cls: 'btn-ghost', onClick: ctx.closeModal },
       { label: a.id ? 'Save' : 'Add accused', cls: 'btn-primary', onClick: function () {
         var name = $('#af-name', bd).value.trim();
         if (!name) { ctx.toast('Enter a name (use “Unknown” if not known yet).', 'error'); return; }
         a.name = name; a.category = $('#af-cat', bd).value; a.alias = $('#af-alias', bd).value.trim();
         a.phones = splitList($('#af-phones', bd).value, true); a.imeis = splitList($('#af-imeis', bd).value, false);
         a.address = $('#af-addr', bd).value.trim(); a.notes = $('#af-notes', bd).value.trim(); a.photo = photo;
         TRN_CASESTORE.saveAccused(a).then(function (x) { ctx.closeModal(); done(x); }, fail);
       } }]);
    $('#af-photo', bd).addEventListener('change', function (e) {
      var f = e.target.files[0]; if (!f) return;
      shrinkImage(f, 256).then(function (url) { photo = url; $('.acc-photo', bd).innerHTML = '<img src="' + esc(url) + '" alt="">'; }, fail);
    });
  }
  function shrinkImage(file, size) {
    return new Promise(function (resolve, reject) {
      var img = new Image(), url = URL.createObjectURL(file);
      img.onload = function () {
        var s = Math.min(1, size / Math.max(img.width, img.height)), cv = document.createElement('canvas');
        cv.width = Math.round(img.width * s); cv.height = Math.round(img.height * s);
        cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height);
        URL.revokeObjectURL(url); resolve(cv.toDataURL('image/jpeg', 0.85));
      };
      img.onerror = function () { URL.revokeObjectURL(url); reject(new Error('That file is not an image this browser can read.')); };
      img.src = url;
    });
  }

  // ------------------------------------------------------------------------------------------------ case view
  function openCase(main, id) {
    ui.view = 'case';
    if (ui.caseId !== id) { ui.caseId = id; ui.scope = { kind: 'case' }; ui.compare = {}; ui.report = 'summary'; ui.enrich = null; }
    return Promise.all([TRN_CASESTORE.getCase(id), TRN_CASESTORE.listAccused(id), TRN_CASESTORE.listFiles(id)]).then(function (r) {
      if (!r[0]) return renderList(main);
      ui.data = { case: r[0], accused: r[1], files: r[2] };
      paintCase(main);
    });
  }
  function accusedById(id) { return (ui.data.accused || []).filter(function (a) { return a.id === id; })[0]; }
  function filesOf(accId) { return ui.data.files.filter(function (f) { return (f.accusedId || null) === accId; }); }
  function scopeFiles() {
    var s = ui.scope;
    if (s.kind === 'accused') return filesOf(s.id);
    if (s.kind === 'caselevel') return filesOf(null);
    if (s.kind === 'file') return ui.data.files.filter(function (f) { return f.id === s.id; });
    return ui.data.files.slice();
  }
  function scopeLabel() {
    var s = ui.scope;
    if (s.kind === 'accused') { var a = accusedById(s.id); return a ? a.name : 'Accused'; }
    if (s.kind === 'caselevel') return 'Case-level files';
    if (s.kind === 'file') { var f = ui.data.files.filter(function (x) { return x.id === s.id; })[0]; return f ? (f.target || f.name) : 'File'; }
    if (s.kind === 'compare') return 'Compare';
    return 'Whole case';
  }
  /** Number -> display name for every report: accused's own numbers and their files' target numbers, plus SDR names. */
  function labels() {
    var m = {};
    if (ui.enrich && ui.enrich.phones) Object.keys(ui.enrich.phones).forEach(function (p) { var x = ui.enrich.phones[p]; if (x && x.sdr && x.sdr.name) m[p] = x.sdr.name + ' (SDR)'; });
    ui.data.accused.forEach(function (a) {
      (a.phones || []).forEach(function (p) { m[p] = a.name; });
      filesOf(a.id).forEach(function (f) { if (f.target) m[f.target] = a.name; });
    });
    return m;
  }
  function reportCtx() { var c = ui.data.case; return { labels: labels(), window: c.from && c.to ? { from: c.from, to: c.to } : null }; }

  function paintCase(main) {
    var c = ui.data.case, d = ui.data;
    var meta = [c.crimeNo && 'Crime no. ' + c.crimeNo, c.station, c.io && 'IO ' + c.io, c.offence,
      c.from && c.to && 'Offence window ' + TRN_CDR.fmtDT(c.from).slice(0, 16) + ' – ' + TRN_CDR.fmtDT(c.to).slice(0, 16)].filter(Boolean);
    main.innerHTML =
      '<div class="card">' +
        '<div class="row"><button class="btn btn-sm btn-ghost" type="button" id="cs-back">← All cases</button><span class="spacer"></span>' +
          '<button class="btn btn-sm" type="button" id="cs-edit">Edit case</button>' +
          '<button class="btn btn-sm" type="button" id="cs-backup">Backup</button>' +
          '<button class="btn btn-sm btn-ghost" type="button" id="cs-del">Delete</button></div>' +
        '<div class="cs-title">' + esc(c.name) + '</div>' +
        (meta.length ? '<div class="row small" style="gap:6px">' + meta.map(function (m) { return '<span class="tag info">' + esc(m) + '</span>'; }).join('') + '</div>' : '') +
      '</div>' +
      '<div class="cs-grid">' +
        '<div class="card" id="cs-people"></div>' +
        '<div class="card" id="cs-files"></div>' +
      '</div>' +
      '<div class="card" id="cs-analysis" style="margin-top:16px"></div>';
    $('#cs-back').addEventListener('click', function () { renderList(main); });
    $('#cs-edit').addEventListener('click', function () { caseForm(c, function () { openCase(main, c.id); }); });
    $('#cs-backup').addEventListener('click', function (e) {
      var b = e.currentTarget; ctx.busy(b, true);
      TRN_CASESTORE.exportCase(c.id).then(function (blob) {
        ctx.busy(b, false); download(blob, safeName(c.name) + '.trncase');
        ctx.toast('Backup saved. Keep it safe: it holds the CDR records.', 'success');
      }, function (er) { ctx.busy(b, false); fail(er); });
    });
    $('#cs-del').addEventListener('click', function () {
      confirmTyped('Delete case', 'This deletes the case, its accused and every CDR file in it from this browser. Make a Backup first if you may need it.', c.name, function () {
        TRN_CASESTORE.deleteCase(c.id).then(function () { ctx.toast('Case deleted.'); renderList(main); }, fail);
      });
    });
    paintPeople(main); paintFiles(main); paintAnalysis(main);
  }

  function paintPeople(main) {
    var box = $('#cs-people'), d = ui.data, s = ui.scope;
    function item(kind, id, title, sub, photo, cat, count) {
      var on = (s.kind === kind && (kind === 'case' || kind === 'caselevel' || s.id === id));
      return '<button type="button" class="acc-item' + (on ? ' on' : '') + '" data-scope="' + kind + '" data-id="' + esc(id || '') + '">' +
        '<span class="acc-av">' + (photo ? '<img src="' + esc(photo) + '" alt="">' : esc(kind === 'accused' ? initials(title) : kind === 'case' ? '∑' : '·')) + '</span>' +
        '<span class="acc-txt"><b>' + esc(title) + '</b><span>' + esc(sub) + '</span></span>' +
        (cat ? '<span class="tag ' + (cat === 'Main accused' ? 'bad' : cat === 'Victim' ? 'info' : 'muted') + '">' + esc(cat) + '</span>' : '') +
        '<span class="acc-n">' + count + '</span></button>';
    }
    box.innerHTML =
      '<div class="row"><h2 style="margin:0">Accused</h2><span class="spacer"></span><button class="btn btn-sm btn-primary" type="button" id="acc-add">Add accused</button></div>' +
      '<div class="acc-list">' +
        item('case', '', 'Whole case', 'every file', '', '', d.files.length) +
        d.accused.map(function (a) {
          var nums = (a.phones || []).concat(filesOf(a.id).map(function (f) { return f.target; })).filter(Boolean).filter(function (x, i, l) { return l.indexOf(x) === i; });
          return item('accused', a.id, a.name, (a.alias ? '“' + a.alias + '” · ' : '') + (nums.join(', ') || 'no numbers yet'), a.photo, a.category, filesOf(a.id).length);
        }).join('') +
        item('caselevel', '', 'Case level', 'files not tied to one accused', '', '', filesOf(null).length) +
      '</div>' +
      (d.accused.length >= 2 || d.files.length >= 2 ? '<button class="btn btn-sm" type="button" id="acc-compare" style="margin-top:12px;width:100%">Compare accused / files…</button>' : '') +
      (s.kind === 'accused' ? '<div class="row" style="margin-top:10px"><button class="btn btn-sm" type="button" id="acc-edit">Edit ' + esc(scopeLabel()) + '</button>' +
        '<button class="btn btn-sm btn-ghost" type="button" id="acc-del">Remove</button></div>' : '');
    $('#acc-add', box).addEventListener('click', function () { accusedForm(null, function (a) { ui.scope = { kind: 'accused', id: a.id }; openCase(main, ui.caseId); }); });
    $all('[data-scope]', box).forEach(function (b) {
      b.addEventListener('click', function () {
        ui.scope = { kind: b.dataset.scope, id: b.dataset.id || null }; ui.shown = 200; ui.filter = ''; ui.sort = null;
        if (TRN_CDR.REPORTS.filter(function (r) { return r.id === ui.report; })[0].multi) ui.report = 'summary';
        paintPeople(main); paintFiles(main); paintAnalysis(main);
      });
    });
    var cmp = $('#acc-compare', box); if (cmp) cmp.addEventListener('click', function () { compareDialog(main); });
    var ed = $('#acc-edit', box); if (ed) ed.addEventListener('click', function () { accusedForm(accusedById(s.id), function () { openCase(main, ui.caseId); }); });
    var del = $('#acc-del', box); if (del) del.addEventListener('click', function () {
      var a = accusedById(s.id);
      ctx.modal('Remove ' + a.name, '<p>Their CDR files stay in the case and move to <b>Case level</b>. Nothing is deleted from the files.</p>',
        [{ label: 'Cancel', cls: 'btn-ghost', onClick: ctx.closeModal },
         { label: 'Remove accused', cls: 'btn-danger', onClick: function () { TRN_CASESTORE.deleteAccused(a.id).then(function () { ctx.closeModal(); ui.scope = { kind: 'case' }; openCase(main, ui.caseId); }, fail); } }]);
    });
  }

  function paintFiles(main) {
    var box = $('#cs-files'), files = scopeFiles(), d = ui.data, s = ui.scope;
    var target = s.kind === 'accused' ? accusedById(s.id).name : s.kind === 'caselevel' ? 'Case level' : null;
    box.innerHTML =
      '<div class="row"><h2 style="margin:0">CDR files · ' + esc(scopeLabel()) + '</h2><span class="spacer"></span>' +
        '<label class="btn btn-sm btn-primary" for="cf-files">Add CDR files</label><input id="cf-files" type="file" multiple accept=".csv,.txt,.tsv,.xlsx" class="hidden"></div>' +
      '<p class="tiny muted" style="margin:6px 0 10px">CSV, TXT or Excel (.xlsx) from any operator. Read on this PC only. ' +
        (target ? 'New files go to <b>' + esc(target) + '</b> unless the number belongs to another accused.' : 'You choose who each file belongs to.') + '</p>' +
      (files.length
        ? '<div class="table-wrap"><table><thead><tr><th>Target</th><th>File</th><th>Records</th><th>Period</th><th>Belongs to</th><th></th></tr></thead><tbody>' +
          files.map(function (f) {
            return '<tr><td class="mono"><button type="button" class="linkish mono" data-fscope="' + esc(f.id) + '">' + esc(f.target || '—') + '</button></td>' +
              '<td class="small" style="max-width:220px;overflow-wrap:anywhere">' + esc(f.name) + (f.warnings && f.warnings.length ? ' <span class="tag warn" title="' + esc(f.warnings.join(' ')) + '">note</span>' : '') + '</td>' +
              '<td>' + fmtN(f.count) + '</td><td class="small">' + esc(TRN_CDR.fmtDate(f.first)) + ' – ' + esc(TRN_CDR.fmtDate(f.last)) + '</td>' +
              '<td><select data-assign="' + esc(f.id) + '" aria-label="Belongs to">' + assignOptions(f.accusedId) + '</select></td>' +
              '<td><button class="btn btn-sm btn-ghost" type="button" data-fdel="' + esc(f.id) + '" aria-label="Delete file">Delete</button></td></tr>';
          }).join('') + '</tbody></table></div>'
        : '<label class="dropzone" for="cf-files">No CDR files here yet. Click to add, or drop files on this card.</label>');
    $('#cf-files', box).addEventListener('change', function (e) { importFiles(main, Array.prototype.slice.call(e.target.files || [])); e.target.value = ''; });
    box.addEventListener('dragover', function (e) { e.preventDefault(); });
    box.addEventListener('drop', function (e) { e.preventDefault(); importFiles(main, Array.prototype.slice.call(e.dataTransfer.files || [])); });
    $all('[data-assign]', box).forEach(function (sel) {
      sel.addEventListener('change', function () {
        var v = sel.value || null;
        TRN_CASESTORE.assignFile(sel.dataset.assign, ui.caseId, v).then(function () { ctx.toast('File re-assigned.'); openCase(main, ui.caseId); }, fail);
      });
    });
    $all('[data-fdel]', box).forEach(function (b) {
      b.addEventListener('click', function () {
        var f = d.files.filter(function (x) { return x.id === b.dataset.fdel; })[0];
        ctx.modal('Delete CDR file', '<p>Delete <b>' + esc(f.name) + '</b> (' + fmtN(f.count) + ' records) from this case?</p>',
          [{ label: 'Cancel', cls: 'btn-ghost', onClick: ctx.closeModal },
           { label: 'Delete file', cls: 'btn-danger', onClick: function () { TRN_CASESTORE.deleteFile(f.id).then(function () { ctx.closeModal(); if (ui.scope.kind === 'file') ui.scope = { kind: 'case' }; openCase(main, ui.caseId); }, fail); } }]);
      });
    });
    $all('[data-fscope]', box).forEach(function (b) {
      b.addEventListener('click', function () { ui.scope = { kind: 'file', id: b.dataset.fscope }; ui.shown = 200; paintPeople(main); paintFiles(main); paintAnalysis(main); });
    });
  }
  function assignOptions(sel) {
    return '<option value=""' + (!sel ? ' selected' : '') + '>Case level</option>' +
      ui.data.accused.map(function (a) { return '<option value="' + esc(a.id) + '"' + (a.id === sel ? ' selected' : '') + '>' + esc(a.name) + '</option>'; }).join('');
  }

  // ------------------------------------------------------------------------------------------------ import
  function readFile(file) {
    return file.arrayBuffer().then(function (buf) {
      return TRN_CASESTORE.sha256(buf).then(function (hash) {
        var isXlsx = /\.xlsx$/i.test(file.name) || (new Uint8Array(buf.slice(0, 2))[0] === 0x50 && new Uint8Array(buf.slice(0, 2))[1] === 0x4b);
        if (/\.xls$/i.test(file.name) && !isXlsx) return { file: file, hash: hash, error: 'Old .xls format: open it in Excel and save as .xlsx or .csv.' };
        var p = isXlsx
          ? TRN_XLSX.readWorkbook(buf).then(function (sheets) { return TRN_CDR.parseCdrTables(sheets.map(function (s) { return s.rows; }), { fileName: file.name }); })
          : Promise.resolve(TRN_CDR.parseCdrText(decodeText(buf), { fileName: file.name }));
        return p.then(function (res) { res.file = file; res.hash = hash; return res; }, function (e) { return { file: file, hash: hash, error: e.message }; });
      });
    });
  }
  function decodeText(buf) {
    var t = new TextDecoder('utf-8').decode(buf);
    if ((t.match(/�/g) || []).length > 20) { try { t = new TextDecoder('windows-1252').decode(buf); } catch (e) { /* keep utf-8 */ } }
    return t;
  }
  function importFiles(main, files) {
    if (!files.length) return;
    ctx.toast('Reading ' + files.length + ' file(s)…');
    Promise.all(files.map(readFile)).then(function (results) {
      var d = ui.data, byPhone = {};
      d.accused.forEach(function (a) { (a.phones || []).forEach(function (p) { byPhone[p] = a.id; }); filesOf(a.id).forEach(function (f) { if (f.target) byPhone[f.target] = a.id; }); });
      var defaultTo = ui.scope.kind === 'accused' ? ui.scope.id : '';
      var html = '<div class="table-wrap"><table><thead><tr><th>File</th><th>Target</th><th>Records</th><th>Belongs to</th></tr></thead><tbody>' +
        results.map(function (r, i) {
          if (r.error) return '<tr><td class="small">' + esc(r.file.name) + '</td><td colspan="3"><span class="tag bad">not read</span> <span class="small">' + esc(r.error) + '</span></td></tr>';
          var dup = d.files.some(function (f) { return f.hash && f.hash === r.hash; });
          var guess = r.target && byPhone[r.target] ? byPhone[r.target] : defaultTo;
          var opts = '<option value="">Case level</option>' + d.accused.map(function (a) { return '<option value="' + esc(a.id) + '"' + (a.id === guess ? ' selected' : '') + '>' + esc(a.name) + '</option>'; }).join('') +
            (r.target ? '<option value="new">New accused: ' + esc(r.target) + '</option>' : '');
          return '<tr><td class="small" style="overflow-wrap:anywhere">' + esc(r.file.name) +
              (dup ? ' <span class="tag warn">already in this case</span>' : '') +
              (r.warnings.length ? '<div class="tiny muted">' + esc(r.warnings.join(' ')) + '</div>' : '') + '</td>' +
            '<td class="mono">' + esc(r.target || '?') + (r.target && byPhone[r.target] ? '<div class="tiny" style="color:var(--ok)">matches ' + esc(accusedById(byPhone[r.target]).name) + '</div>' : '') + '</td>' +
            '<td>' + fmtN(r.records.length) + '<div class="tiny muted">' + esc(TRN_CDR.fmtDate(r.records[0].t)) + ' – ' + esc(TRN_CDR.fmtDate(r.records[r.records.length - 1].t)) + '</div></td>' +
            '<td><select data-imp="' + i + '"' + (dup ? ' data-dup="1"' : '') + '>' + opts + '</select>' +
              (dup ? '<label class="tiny"><input type="checkbox" data-skip="' + i + '" checked> skip duplicate</label>' : '') + '</td></tr>';
        }).join('') + '</tbody></table></div>' +
        '<p class="tiny muted">Columns are matched by name for every operator format. Check the target number before importing: it is the number the CDR is for.</p>';
      var good = results.filter(function (r) { return !r.error; });
      var bd = ctx.modal('Add ' + files.length + ' CDR file(s)', html, [
        { label: 'Cancel', cls: 'btn-ghost', onClick: ctx.closeModal },
        { label: 'Import', cls: 'btn-primary', onClick: function () {
          var jobs = Promise.resolve(), n = 0;
          results.forEach(function (r, i) {
            if (r.error) return;
            var sk = $('[data-skip="' + i + '"]', bd); if (sk && sk.checked) return;
            var v = $('[data-imp="' + i + '"]', bd).value;
            jobs = jobs.then(function () {
              var accP = v === 'new'
                ? TRN_CASESTORE.saveAccused({ caseId: ui.caseId, name: r.target, category: 'Unknown', phones: [r.target], imeis: [] }).then(function (a) { return a.id; })
                : Promise.resolve(v || null);
              return accP.then(function (accId) {
                var recs = r.records, dated = recs.filter(function (x) { return x.t; });
                n++;
                return TRN_CASESTORE.addFile({ caseId: ui.caseId, accusedId: accId, kind: 'CDR', name: r.file.name, size: r.file.size, hash: r.hash,
                  target: r.target, fields: r.fields, count: recs.length, first: dated.length ? dated[0].t : 0, last: dated.length ? dated[dated.length - 1].t : 0,
                  warnings: r.warnings }, recs);
              });
            });
          });
          jobs.then(function () { ctx.closeModal(); ctx.toast(n + ' file(s) added.', 'success'); openCase(main, ui.caseId); }, fail);
        } }]);
      if (!good.length) $('#m-acts .btn-primary', bd).disabled = true;
    }, fail);
  }

  // ------------------------------------------------------------------------------------------------ compare
  function compareDialog(main) {
    var d = ui.data;
    var items = d.accused.filter(function (a) { return filesOf(a.id).length; }).map(function (a) { return { key: a.id, label: a.name, sub: filesOf(a.id).length + ' file(s)' }; })
      .concat(filesOf(null).map(function (f) { return { key: 'file:' + f.id, label: f.target || f.name, sub: 'case-level file' }; }));
    if (items.length < 2) { ctx.toast('Add CDR files for at least two accused (or two case-level files) to compare.', 'error'); return; }
    var bd = ctx.modal('Compare', '<p class="small muted">Pick two or more. Reports then show what they share: common numbers, direct contact, shared handsets and towers, possible meetings and call chains.</p>' +
      items.map(function (it) {
        return '<label class="chip' + (ui.compare[it.key] ? ' on' : '') + '" style="margin:4px"><input type="checkbox" data-cmp="' + esc(it.key) + '"' + (ui.compare[it.key] ? ' checked' : '') + '> ' + esc(it.label) + ' <span class="apis">' + esc(it.sub) + '</span></label>';
      }).join(''),
      [{ label: 'Cancel', cls: 'btn-ghost', onClick: ctx.closeModal },
       { label: 'Compare', cls: 'btn-primary', onClick: function () {
         var sel = {}; $all('[data-cmp]', bd).forEach(function (c) { if (c.checked) sel[c.dataset.cmp] = true; });
         if (Object.keys(sel).length < 2) { ctx.toast('Pick at least two.', 'error'); return; }
         ui.compare = sel; ui.scope = { kind: 'compare' }; ui.report = 'common_numbers'; ui.shown = 200; ctx.closeModal();
         paintPeople(main); paintFiles(main); paintAnalysis(main);
       } }]);
    $all('[data-cmp]', bd).forEach(function (c) { c.addEventListener('change', function () { c.parentNode.classList.toggle('on', c.checked); }); });
  }
  function compareGroups() {
    var keys = Object.keys(ui.compare), fileIds = [];
    var plan = keys.map(function (k) {
      if (k.indexOf('file:') === 0) { var f = ui.data.files.filter(function (x) { return x.id === k.slice(5); })[0]; return f ? { label: f.target || f.name, files: [f], subjects: f.target ? [f.target] : [] } : null; }
      var a = accusedById(k); if (!a) return null;
      var fs = filesOf(a.id);
      return { label: a.name, files: fs, subjects: (a.phones || []).concat(fs.map(function (f) { return f.target; }).filter(Boolean)) };
    }).filter(Boolean);
    plan.forEach(function (g) { g.files.forEach(function (f) { fileIds.push(f.id); }); });
    return TRN_CASESTORE.getRecordsMany(fileIds).then(function (recMap) {
      return plan.map(function (g) {
        var recs = []; g.files.forEach(function (f) { recs = recs.concat(recMap[f.id] || []); });
        recs.sort(function (x, y) { return x.t - y.t; });
        return { label: g.label, recs: recs, subjects: g.subjects };
      });
    });
  }
  function scopeRecords() {
    var files = scopeFiles();
    return TRN_CASESTORE.getRecordsMany(files.map(function (f) { return f.id; })).then(function (m) {
      if (files.length === 1) return m[files[0].id] || [];
      var all = []; files.forEach(function (f) { all = all.concat(m[f.id] || []); });
      return all.sort(function (x, y) { return x.t - y.t; });
    });
  }

  // ------------------------------------------------------------------------------------------------ analysis
  function paintAnalysis(main) {
    var box = $('#cs-analysis'), multi = ui.scope.kind === 'compare';
    if (!ui.data.files.length) { box.innerHTML = '<h2>Reports</h2><div class="empty small">Add CDR files to see the reports.</div>'; return; }
    var reps = TRN_CDR.REPORTS.filter(function (r) { return r.multi === multi; });
    if (!reps.some(function (r) { return r.id === ui.report; })) ui.report = reps[0].id;
    var groups = [];
    reps.forEach(function (r) { if (groups.indexOf(r.group) < 0) groups.push(r.group); });
    box.innerHTML =
      '<div class="row"><h2 style="margin:0">Reports · ' + esc(scopeLabel()) + (multi ? ': ' + esc(Object.keys(ui.compare).map(function (k) { return k.indexOf('file:') === 0 ? (ui.data.files.filter(function (f) { return 'file:' + f.id === k; })[0] || {}).target : (accusedById(k) || {}).name; }).join(', ')) : '') + '</h2>' +
        '<span class="spacer"></span>' +
        (multi ? '' : '<button class="btn btn-sm" type="button" id="an-enrich" title="Sends up to 100 of the most frequent numbers, towers and IMEIs to your server for SDR names and tower addresses (logged like any search)">Look up names & towers</button>') +
        '<button class="btn btn-sm" type="button" id="an-xlsx">Excel: all reports</button>' +
        '<button class="btn btn-sm btn-primary" type="button" id="an-pdf">PDF case report</button></div>' +
      '<div id="an-tiles" style="margin-top:12px"></div>' +
      '<div class="rep-groups">' + groups.map(function (g) {
        return '<div class="rep-group"><span class="label">' + esc(g) + '</span><div class="row" style="gap:6px">' +
          reps.filter(function (r) { return r.group === g; }).map(function (r) {
            return '<button type="button" class="chip' + (r.id === ui.report ? ' on' : '') + '" data-rep="' + r.id + '" title="' + esc(r.desc) + '">' + esc(r.title) + '</button>';
          }).join('') + '</div></div>';
      }).join('') + '</div>' +
      '<div id="an-out" style="margin-top:14px"><p class="muted small">Working…</p></div>';
    $all('[data-rep]', box).forEach(function (b) { b.addEventListener('click', function () { ui.report = b.dataset.rep; ui.shown = 200; ui.sort = null; ui.filter = ''; paintAnalysis(main); }); });
    $('#an-xlsx', box).addEventListener('click', function (e) { exportExcel(e.currentTarget); });
    $('#an-pdf', box).addEventListener('click', function (e) { exportPdf(e.currentTarget); });
    var en = $('#an-enrich', box); if (en) en.addEventListener('click', function (e) { enrich(e.currentTarget, main); });
    var rep = reps.filter(function (r) { return r.id === ui.report; })[0];
    var data = multi ? compareGroups() : scopeRecords();
    data.then(function (input) {
      ui.recs = multi ? null : input;
      if (!multi) paintTiles(input);
      else $('#an-tiles', box).innerHTML = '';
      ui.result = TRN_CDR.runReport(rep.id, input, reportCtx());
      paintTable(rep);
    }).catch(function (e) { $('#an-out', box).innerHTML = '<div class="alert alert-danger">' + esc(e.message) + '</div>'; });
  }
  function paintTiles(recs) {
    var o = TRN_CDR.overview(recs);
    function t(k, v) { return '<div class="stat-tile"><div class="st-k">' + esc(k) + '</div><div class="st-v">' + esc(v) + '</div></div>'; }
    $('#an-tiles').innerHTML = '<div class="stat-grid">' + t('Records', fmtN(o.records)) + t('Calls', fmtN(o.calls)) + t('SMS', fmtN(o.sms)) + t('Talk time', TRN_CDR.fmtDur(o.talk)) +
      t('Parties', fmtN(o.parties)) + t('Towers', fmtN(o.cells)) + t('Handsets', fmtN(o.imeis)) + t('Active days', fmtN(o.days)) + '</div>' +
      (o.first ? '<p class="tiny muted" style="margin:8px 0 0">From ' + esc(TRN_CDR.fmtDT(o.first)) + ' to ' + esc(TRN_CDR.fmtDT(o.last)) + '</p>' : '');
  }
  function cellHtml(v, kind) {
    if (v === '' || v == null) return '';
    if (kind === 'dt') return '<span class="mono">' + esc(TRN_CDR.fmtDT(v)) + '</span>';
    if (kind === 'date') return '<span class="mono">' + esc(TRN_CDR.fmtDate(v)) + '</span>';
    if (kind === 'dur') return '<span class="mono">' + esc(TRN_CDR.fmtDur(v)) + '</span>';
    if (kind === 'num') return fmtN(v);
    if (kind === 'phone') return TRN_CDR.isMobile(String(v)) ? '<button type="button" class="linkish mono" data-pivot-phone="' + esc(v) + '" title="Search this number">' + esc(v) + '</button>' : '<span class="mono">' + esc(v) + '</span>';
    return esc(v);
  }
  function plain(v, kind) {
    if (v === '' || v == null) return '';
    if (kind === 'dt') return TRN_CDR.fmtDT(v);
    if (kind === 'date') return TRN_CDR.fmtDate(v);
    if (kind === 'dur') return TRN_CDR.fmtDur(v);
    return v;
  }
  function paintTable(rep) {
    var out = $('#an-out'), res = ui.result;
    if (!out) return;
    var rows = res.rows;
    if (ui.filter) {
      var q = ui.filter.toLowerCase();
      rows = rows.filter(function (r) { return res.cols.some(function (c) { return String(plain(r[c.k], c.kind)).toLowerCase().indexOf(q) >= 0; }); });
    }
    if (ui.sort) {
      var k = ui.sort.k, dir = ui.sort.dir;
      rows = rows.slice().sort(function (x, y) { var a = x[k], b = y[k]; if (a === b) return 0; if (a === '' || a == null) return 1; if (b === '' || b == null) return -1; return (a > b ? 1 : -1) * dir; });
    }
    var shown = rows.slice(0, ui.shown);
    out.innerHTML =
      '<div class="row"><div><b>' + esc(rep.title) + '</b> <span class="small muted">' + esc(rep.desc) + '</span></div><span class="spacer"></span>' +
        '<input type="search" id="an-filter" placeholder="Filter rows" value="' + esc(ui.filter) + '" style="max-width:220px" aria-label="Filter rows">' +
        '<button class="btn btn-sm" type="button" id="an-one">Excel: this report</button></div>' +
      (res.note ? '<div class="alert alert-info small" style="margin-top:10px">' + esc(res.note) + '</div>' : '') +
      (rows.length
        ? '<div class="table-wrap" style="margin-top:10px"><table class="grid"><thead><tr>' +
            res.cols.map(function (c) { return '<th data-sort="' + c.k + '" class="' + (c.kind === 'num' || c.kind === 'dur' ? 'num' : '') + '">' + esc(c.label) + (ui.sort && ui.sort.k === c.k ? (ui.sort.dir > 0 ? ' ▲' : ' ▼') : '') + '</th>'; }).join('') +
          '</tr></thead><tbody>' +
            shown.map(function (r) { return '<tr>' + res.cols.map(function (c) { return '<td class="' + (c.kind === 'num' || c.kind === 'dur' ? 'num' : '') + '">' + cellHtml(r[c.k], c.kind) + '</td>'; }).join('') + '</tr>'; }).join('') +
          '</tbody></table></div>' +
          '<div class="row small muted" style="margin-top:8px">Showing ' + fmtN(shown.length) + ' of ' + fmtN(rows.length) + ' rows' +
            (rows.length > shown.length ? '<button class="btn btn-sm" type="button" id="an-more">Show 500 more</button>' : '') + '</div>'
        : (res.note ? '' : '<div class="empty small">Nothing to show for this report.</div>'));
    var f = $('#an-filter', out);
    f.addEventListener('input', function () { ui.filter = f.value; ui.shown = 200; var pos = f.selectionStart; paintTable(rep); var nf = $('#an-filter'); nf.focus(); nf.setSelectionRange(pos, pos); });
    $all('[data-sort]', out).forEach(function (th) {
      th.addEventListener('click', function () {
        var k = th.dataset.sort; ui.sort = ui.sort && ui.sort.k === k ? { k: k, dir: -ui.sort.dir } : { k: k, dir: -1 }; paintTable(rep);
      });
    });
    var more = $('#an-more', out); if (more) more.addEventListener('click', function () { ui.shown += 500; paintTable(rep); });
    $('#an-one', out).addEventListener('click', function (e) { exportSheets([sheetFor(rep, ui.result)], scopeLabel() + ' - ' + rep.title, e.currentTarget); });
    $all('[data-pivot-phone]', out).forEach(function (b) { b.addEventListener('click', function () { if (ctx.pivotPhone) ctx.pivotPhone(b.dataset.pivotPhone); }); });
  }

  // ------------------------------------------------------------------------------------------------ enrichment
  function enrich(btn, main) {
    var recs = ui.recs || [];
    if (!recs.length) return;
    var phones = TRN_CDR.summaryRows(recs, {}).map(function (r) { return r.b; }).filter(TRN_CDR.isMobile).slice(0, 100);
    var cells = TRN_CDR.runReport('max_stay', recs).rows.map(function (r) { return r.c; }).slice(0, 100);
    var imeis = TRN_CDR.runReport('imei', recs).rows.map(function (r) { return r.im; }).slice(0, 20);
    ctx.busy(btn, true);
    ctx.call('cdr_enrich', { phones: phones, cgis: cells, imeis: imeis, caseRef: ui.data.case.crimeNo || ui.data.case.name }).then(function (res) {
      ctx.busy(btn, false);
      ui.enrich = mergeEnrich(ui.enrich, res);
      var nNames = Object.keys(res.phones || {}).filter(function (p) { return res.phones[p] && res.phones[p].sdr; }).length;
      var nCells = Object.keys(res.cells || {}).length;
      // Tower addresses go into the records of this scope so every report and export shows them.
      return applyCells(res.cells || {}).then(function () {
        ctx.toast('Found ' + nNames + ' SDR names and ' + nCells + ' tower addresses' + ((res.skipped || []).length ? ' (not allowed for you: ' + res.skipped.join(', ') + ')' : '') + '.', 'success');
        paintAnalysis(main);
      });
    }, function (e) { ctx.busy(btn, false); fail(e); });
  }
  function mergeEnrich(a, b) {
    a = a || { phones: {}, cells: {}, imeis: {} };
    ['phones', 'cells', 'imeis'].forEach(function (k) { Object.keys((b && b[k]) || {}).forEach(function (x) { a[k][x] = b[k][x]; }); });
    return a;
  }
  function applyCells(cells) {
    var files = scopeFiles(), keys = Object.keys(cells);
    if (!keys.length) return Promise.resolve();
    return TRN_CASESTORE.getRecordsMany(files.map(function (f) { return f.id; })).then(function (m) {
      var jobs = files.map(function (f) {
        var recs = m[f.id] || [], changed = false;
        recs.forEach(function (r) {
          [['c1', 'a1', 'la1', 'lo1'], ['c2', 'a2', 'la2', 'lo2']].forEach(function (k) {
            var hit = r[k[0]] && cells[r[k[0]]];
            if (!hit) return;
            if (!r[k[1]] && hit.address) { r[k[1]] = hit.address; changed = true; }
            if (r[k[2]] == null && hit.latitude != null && hit.longitude != null) { r[k[2]] = hit.latitude; r[k[3]] = hit.longitude; changed = true; }
          });
        });
        return changed ? TRN_CASESTORE.addFile(f, recs) : null;
      });
      return Promise.all(jobs);
    });
  }

  // ------------------------------------------------------------------------------------------------ exports
  function safeName(s) { return String(s || 'case').replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '_').slice(0, 60) || 'case'; }
  function download(blob, name) {
    var url = URL.createObjectURL(blob), a = document.createElement('a');
    a.href = url; a.download = name; document.body.appendChild(a); a.click();
    setTimeout(function () { URL.revokeObjectURL(url); a.remove(); }, 2000);
  }
  function sheetFor(rep, res) {
    return { name: rep.title, title: ui.data.case.name + ' · ' + scopeLabel() + ' · ' + rep.title,
      header: res.cols.map(function (c) { return c.label; }),
      rows: res.rows.map(function (r) { return res.cols.map(function (c) { var v = plain(r[c.k], c.kind); return c.kind === 'num' ? v : (v === '' ? '' : String(v)); }); }) };
  }
  function exportSheets(sheets, title, btn) {
    if (btn) ctx.busy(btn, true);
    return TRN_XLSX.writeWorkbook(sheets, { title: title }).then(function (blob) {
      if (btn) ctx.busy(btn, false);
      download(blob, safeName(title) + '.xlsx');
      ctx.toast('Excel saved: ' + sheets.length + ' sheet(s).', 'success');
    }, function (e) { if (btn) ctx.busy(btn, false); fail(e); });
  }
  function exportExcel(btn) {
    var multi = ui.scope.kind === 'compare';
    var reps = TRN_CDR.REPORTS.filter(function (r) { return r.multi === multi; });
    (multi ? compareGroups() : scopeRecords()).then(function (input) {
      var rc = reportCtx();
      var sheets = reps.map(function (r) { return sheetFor(r, TRN_CDR.runReport(r.id, input, rc)); }).filter(function (s) { return s.rows.length; });
      return exportSheets(sheets, ui.data.case.name + ' - ' + scopeLabel(), btn);
    }).catch(fail);
  }

  /** The PDF case report: case details, then for each accused a narrative and key tables, then what they share. */
  function exportPdf(btn) {
    var c = ui.data.case, d = ui.data, rc = reportCtx();
    var people = d.accused.filter(function (a) { return filesOf(a.id).length; });
    var allIds = d.files.map(function (f) { return f.id; });
    ctx.busy(btn, true);
    TRN_CASESTORE.getRecordsMany(allIds).then(function (m) {
      function recsOf(files) { var r = []; files.forEach(function (f) { r = r.concat(m[f.id] || []); }); return r.sort(function (x, y) { return x.t - y.t; }); }
      function tbl(title, id, recs, limit, pick) {
        var res = TRN_CDR.runReport(id, recs, rc), cols = pick ? res.cols.filter(function (x) { return pick.indexOf(x.k) >= 0; }) : res.cols;
        return { type: 'table', title: title, head: cols.map(function (x) { return x.label; }),
          rows: res.rows.slice(0, limit).map(function (r) { return cols.map(function (x) { return String(plain(r[x.k], x.kind)); }); }) };
      }
      var blocks = [{ type: 'kv', title: 'Case', rows: [['Case', c.name], ['Crime / FIR no.', c.crimeNo || ''], ['Police station', c.station || ''], ['Investigating officer', c.io || ''],
        ['Offence', c.offence || ''], ['Offence window', c.from && c.to ? TRN_CDR.fmtDT(c.from) + ' to ' + TRN_CDR.fmtDT(c.to) : ''],
        ['Accused', d.accused.map(function (a) { return a.name + ' (' + a.category + ')'; }).join(', ')], ['CDR files', String(d.files.length)]] }];
      var sections = people.map(function (a) { return { title: a.name, tags: [{ text: a.category, tone: a.category === 'Main accused' ? 'bad' : 'muted' }], acc: a, recs: recsOf(filesOf(a.id)) }; });
      if (filesOf(null).length) sections.push({ title: 'Case-level files', tags: [], recs: recsOf(filesOf(null)) });
      sections.forEach(function (s) {
        var o = TRN_CDR.overview(s.recs);
        blocks.push({ type: 'heading', text: s.title, tags: s.tags });
        var kv = [];
        if (s.acc) kv.push(['Alias', s.acc.alias || ''], ['Numbers', (s.acc.phones || []).concat(filesOf(s.acc.id).map(function (f) { return f.target; })).filter(Boolean).filter(function (x, i, l) { return l.indexOf(x) === i; }).join(', ')],
          ['Address', s.acc.address || '']);
        kv.push(['Records', fmtN(o.records) + ' (' + fmtN(o.calls) + ' calls, ' + fmtN(o.sms) + ' SMS)'], ['Period', TRN_CDR.fmtDT(o.first) + ' to ' + TRN_CDR.fmtDT(o.last)],
          ['Parties / towers / handsets', o.parties + ' / ' + o.cells + ' / ' + o.imeis]);
        blocks.push({ type: 'kv', title: 'Overview', rows: kv });
        blocks.push({ type: 'note', tone: 'info', text: TRN_CDR.narrative(s.recs, rc).join(' ') });
        blocks.push(tbl('Top contacts', 'summary', s.recs, 15, ['b', 'name', 'total', 'callIn', 'callOut', 'smsIn', 'smsOut', 'dur', 'last']));
        blocks.push(tbl('Likely home and work towers', 'home_work', s.recs, 6, ['role', 'c', 'addr', 'total', 'days']));
        blocks.push(tbl('Most used towers', 'max_stay', s.recs, 10, ['c', 'addr', 'total', 'day', 'night', 'days']));
        blocks.push(tbl('Handsets', 'device_changes', s.recs, 10, ['from', 'until', 'im', 'n']));
        blocks.push(tbl('Contact profile (flagged)', 'profile', s.recs, 12, ['b', 'name', 'tags', 'total']));
        if (rc.window) blocks.push(tbl('New numbers in the offence window', 'new_numbers', s.recs, 15, ['b', 'name', 'total', 'first']));
      });
      if (sections.length >= 2) {
        var groups = sections.map(function (s) { return { label: s.title, recs: s.recs, subjects: s.acc ? (s.acc.phones || []).concat(filesOf(s.acc.id).map(function (f) { return f.target; }).filter(Boolean)) : [] }; });
        blocks.push({ type: 'heading', text: 'What the accused share' });
        [['Accused to accused', 'target_to_target', 20], ['Common numbers', 'common_numbers', 25], ['Common handsets', 'common_imei', 10], ['Common towers', 'common_cells', 15], ['Possible meetings (same tower within 30 min)', 'meetings', 20], ['Call chains (within 5 min)', 'chains', 15]]
          .forEach(function (x) {
            var res = TRN_CDR.runReport(x[1], groups, rc);
            if (res.rows.length) blocks.push({ type: 'table', title: x[0], head: res.cols.map(function (k) { return k.label; }), rows: res.rows.slice(0, x[2]).map(function (r) { return res.cols.map(function (k) { return String(plain(r[k.k], k.kind)); }); }) });
          });
      }
      blocks.push({ type: 'note', tone: 'warn', text: 'Computed on the investigating officer\'s PC from the CDR files listed. Tower positions and possible meetings are indicators to verify, not proof of presence.' });
      var model = { title: 'CDR analysis report', subtitle: c.name, query: c.crimeNo || c.name, sources: ['CDR files (' + d.files.length + ')'], blocks: blocks };
      // The server issues the report ID and writes the audit row. It gets a label and the case reference only.
      return ctx.call('export_pdf', { model: { query: 'CDR case report' }, caseRef: c.crimeNo || c.name }).then(function (meta) {
        meta.caseRef = c.crimeNo || c.name;
        var blob = TRN_PDF.build(model, meta, typeof TRINETRA_LOGO_DATA_URI !== 'undefined' ? TRINETRA_LOGO_DATA_URI : '');
        ctx.busy(btn, false);
        download(blob, (meta.reportId || safeName(c.name)) + '.pdf');
        ctx.toast('PDF saved (' + meta.reportId + ').', 'success');
      });
    }).catch(function (e) { ctx.busy(btn, false); fail(e); });
  }

  function confirmTyped(title, message, expected, onOk) {
    var bd = ctx.modal(title, '<p class="small">' + esc(message) + '</p><div class="field"><label>Type <b>' + esc(expected) + '</b> to confirm</label><input type="text" id="ct-inp" autocomplete="off"></div>',
      [{ label: 'Cancel', cls: 'btn-ghost', onClick: ctx.closeModal },
       { label: 'Delete', cls: 'btn-danger', onClick: function () { if ($('#ct-inp', bd).value.trim() !== expected) { ctx.toast('The text does not match.', 'error'); return; } ctx.closeModal(); onOk(); } }]);
  }

  return { init: init, render: render };
})();
