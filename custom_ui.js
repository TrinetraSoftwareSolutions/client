/* Trinetra Client Console: "Datasets" tab. Searches the custom datasets the administrator has published.
 * app.js calls TRN_CUSTOM.render(main, ctx) with ctx = { call, esc, toast, busy, caseRef(), setCaseRef(v) }. */
(function () {
  'use strict';

  var st = { datasets: null, datasetId: '', query: '', results: null };

  function $(s, r) { return (r || document).querySelector(s); }

  function render(main, ctx) {
    var esc = ctx.esc;
    main.innerHTML =
      '<div class="card">' +
        '<h2>Datasets</h2>' +
        '<p class="small muted">Search the additional datasets your administrator has published: by phone, email, IMEI, IMSI, vehicle number, PAN, Aadhaar, IP address, ID, or name.</p>' +
        '<form id="cd-form">' +
          '<div class="field"><label for="cd-case">Case / FIR / GD reference</label><input id="cd-case" type="text" required maxlength="120" placeholder="Printed in the audit log" value="' + esc(ctx.caseRef()) + '"></div>' +
          '<div class="row"><input id="cd-q" type="text" required minlength="3" maxlength="200" style="flex:1" placeholder="What to search for" value="' + esc(st.query) + '">' +
            '<select id="cd-ds" style="max-width:260px"><option value="">All datasets</option></select>' +
            '<button class="btn btn-primary" type="submit" id="cd-go">Search</button></div>' +
        '</form>' +
      '</div>' +
      '<div id="cd-out" style="margin-top:14px"></div>' +
      '<div id="cd-list" class="card" style="margin-top:14px"></div>';

    $('#cd-case').addEventListener('input', function () { ctx.setCaseRef(this.value); });
    $('#cd-form').addEventListener('submit', function (e) {
      e.preventDefault();
      st.query = $('#cd-q').value.trim();
      st.datasetId = $('#cd-ds').value;
      var p = { query: st.query, caseRef: $('#cd-case').value.trim() };
      if (st.datasetId) p.datasetId = Number(st.datasetId);
      var b = $('#cd-go'); ctx.busy(b, true);
      ctx.call('custom_search', p).then(function (r) { st.results = r; paintResults(ctx); }, function (err) { ctx.toast(err.message || String(err), 'error'); })
        .then(function () { ctx.busy(b, false); });
    });

    function paintList() {
      var sel = $('#cd-ds'); var box = $('#cd-list');
      if (!sel || !box) return;
      var ds = st.datasets || [];
      ds.forEach(function (d) {
        var o = document.createElement('option');
        o.value = String(d.id); o.textContent = d.name;
        if (String(d.id) === st.datasetId) o.selected = true;
        sel.appendChild(o);
      });
      box.innerHTML = '<h3>Available datasets</h3>' + (ds.length ? '<table><tbody>' + ds.map(function (d) {
        return '<tr><td><b>' + esc(d.name) + '</b><div class="small muted">' + esc(d.description) + '</div></td><td class="small">' + esc(d.category) +
          '</td><td class="small mono">' + Number(d.rowCount || 0).toLocaleString('en-IN') + ' records</td></tr>';
      }).join('') + '</tbody></table>' : '<div class="empty small">No datasets have been published yet.</div>');
    }
    if (st.datasets) paintList();
    else ctx.call('custom_datasets_list', {}).then(function (r) { st.datasets = r.datasets || []; paintList(); }, function () { st.datasets = []; paintList(); });
    if (st.results) paintResults(ctx);
  }

  function paintResults(ctx) {
    var esc = ctx.esc, box = $('#cd-out'), r = st.results;
    if (!box || !r) return;
    if (!r.results.length) {
      box.innerHTML = '<div class="card"><div class="empty">No match in the published datasets.</div></div>';
      return;
    }
    box.innerHTML = '<div class="small muted" style="margin-bottom:6px">' + r.total + ' result(s)</div>' + r.results.map(function (x) {
      return '<div class="card" style="margin-bottom:10px"><div class="row"><span class="tag info">' + esc(x.dataset) + '</span>' +
        '<span class="tag muted">' + esc(x.category) + '</span><span class="spacer"></span><span class="tiny muted">' + esc(x.matchedOn) + '</span></div>' +
        (x.title ? '<div style="font-weight:600;font-size:16px;margin-top:6px">' + esc(x.title) + '</div>' : '') +
        (x.subtitle ? '<div class="small muted">' + esc(x.subtitle) + '</div>' : '') +
        '<table style="margin-top:6px"><tbody>' + (x.fields || []).map(function (f) {
          return '<tr><th style="width:38%">' + esc(f.label) + '</th><td>' + esc(f.value) + '</td></tr>';
        }).join('') + '</tbody></table></div>';
    }).join('');
  }

  window.TRN_CUSTOM = { render: render, reset: function () { st = { datasets: null, datasetId: '', query: '', results: null }; } };
})();
