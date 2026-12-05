/*
 * PdfJs.html -- the report PDF, drawn in the browser in the console / app theme (user, 2026-10-17: "the PDF has to
 * be in the same theme as the application").
 *
 * Why in the browser: Apps Script's HTML -> PDF converter drops EVERY background colour (probed 2026-10-17: body,
 * table / tr / td bgcolor, inline and style-sheet background-color, background images -- all ignored), so a dark
 * PDF can't come from it. jsPDF + jspdf-autotable (cdnjs, Index.html) draw real filled shapes and selectable text.
 * The server still issues the report ID, writes the audit row and says who generated it (Api.gs export_pdf);
 * this file only lays the model out.
 *
 * TRN_PDF.build(model, meta, logoDataUri) -> Blob
 *   meta: { reportId, caseRef, generatedAt, sessionId, generatedBy? }
 * Theme = Styles.html :root (ui/theme/Color.kt): black page, #121212 surfaces, mint #19ffb6 -> blue #3a9cff.
 * The built-in PDF fonts (Helvetica / Courier) cover Western text only: other scripts print as "?".
 * Shared with the Trinetra Client Console (tools/sync_from_admin.py copies this file).
 */
var TRN_PDF = (function () {
  var C = { bg: '#000000', surface: '#121212', raised: '#1c1c1c', zebra: '#0b0b0b', line: '#262626', lineStrong: '#383838',
    text: '#ffffff', text2: '#9a9a9a', text3: '#6a6a6a', mint: '#19ffb6', blue: '#3a9cff', blueStrong: '#6dbbff', bad: '#e63946' };
  // [fill, text, border] -- Styles.html .tag.<tone>, the rgba tints pre-mixed onto black
  var TONE = { good: ['#05190c', '#7ee2a4', '#0c4521'], warn: ['#221808', '#f2a93a', '#553b14'], bad: ['#200809', '#ff8a93', '#5c171c'],
    info: ['#07131f', '#6dbbff', '#14375a'], mint: ['#031a13', '#19ffb6', '#095a40'], muted: ['#1c1c1c', '#9a9a9a', '#2e2e2e'] };
  var GRAD = ['#19ffb6', '#1cf3bf', '#1fe6c8', '#22dad1', '#25cdda', '#28c1e3', '#2bb4ec', '#2ea8f5', '#3a9cff'];
  var CP1252 = '€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ';

  /** Text the built-in fonts can print: a few symbols spelled out, anything else outside Windows-1252 as "?". */
  function t(s) {
    return String(s == null ? '' : s).replace(/₹/g, 'Rs.').replace(/→/g, '->').replace(/←/g, '<-').replace(/↗/g, '')
      .replace(/[✓✔⚠️]/g, '').replace(/\r/g, '')
      .replace(/[^\n -ÿ]/g, function (c) { return CP1252.indexOf(c) !== -1 ? c : '?'; });
  }

  function build(model, meta, logo) {
    var jsPDF = window.jspdf && window.jspdf.jsPDF;
    if (!jsPDF) throw new Error('The PDF library could not load (check the internet connection) -- try again.');
    var doc = new jsPDF({ unit: 'pt', format: 'a4', compress: true });
    if (typeof doc.autoTable !== 'function') throw new Error('The PDF table library could not load -- try again.');
    var W = doc.internal.pageSize.getWidth(), H = doc.internal.pageSize.getHeight(), M = 32, CW = W - 2 * M, BOTTOM = H - 34;
    var y = M, pageNo = 0;

    // every page: black background + the footer line, drawn first so the content (and the disclaimer) come after it
    function paintPage() {
      pageNo++;
      doc.setFillColor(C.bg); doc.rect(0, 0, W, H, 'F');
      doc.setFont('courier', 'normal'); doc.setFontSize(6.5); doc.setTextColor(C.text3);
      doc.text(t('TRINETRA  |  ' + (meta.reportId || '') + '  |  CONFIDENTIAL - POLICE / LEA ONLY'), M, H - 16);
      doc.text('Page ' + pageNo, W - M, H - 16, { align: 'right' });
    }
    doc.internal.events.subscribe('addPage', function () { paintPage(); y = M; });
    paintPage();
    function ensure(h) { if (y + h > BOTTOM) { doc.addPage(); } }
    function gradBar(yy, h) {
      var w = CW / GRAD.length;
      GRAD.forEach(function (c, i) { doc.setFillColor(c); doc.rect(M + i * w, yy, w + 0.5, h, 'F'); });
    }
    function wrap(text, width, size, font, style) {
      doc.setFont(font || 'helvetica', style || 'normal'); doc.setFontSize(size);
      return doc.splitTextToSize(t(text), width);
    }
    function pill(text, tone, xRight, yMid) {
      var c = TONE[tone] || TONE.muted, s = t(text);
      doc.setFont('courier', 'normal'); doc.setFontSize(7);
      var w = doc.getTextWidth(s) + 10, x = xRight - w;
      doc.setFillColor(c[0]); doc.setDrawColor(c[2]); doc.setLineWidth(0.6);
      doc.roundedRect(x, yMid - 6, w, 12, 6, 6, 'FD');
      doc.setTextColor(c[1]); doc.text(s, x + 5, yMid + 2.4);
      return x - 4;
    }
    function tagsWidth(tags) {
      doc.setFont('courier', 'normal'); doc.setFontSize(7);
      return (tags || []).reduce(function (a, g) { return a + doc.getTextWidth(t(g.text)) + 14; }, 0);
    }
    // section label: the console's h3 -- mono, uppercase, grey, with a mint tick and a hairline
    function label(text) {
      if (!text) return;
      ensure(30);
      y += 10;
      doc.setFillColor(C.mint); doc.rect(M, y, 3, 11, 'F');
      doc.setFont('courier', 'bold'); doc.setFontSize(7.5); doc.setTextColor(C.text2);
      doc.text(t(String(text).toUpperCase()), M + 8, y + 8.5, { charSpace: 0.8 });
      doc.setDrawColor(C.line); doc.setLineWidth(0.5); doc.line(M + 8, y + 12.5, M + CW, y + 12.5);
      y += 16;
    }
    var cellText = function (c) {
      if (c && typeof c === 'object') {
        if (c.tag) return c.text;
        if (typeof c.link === 'string') return (c.text && c.text !== c.link) ? c.text + ': ' + c.link : c.link;
      }
      return c == null ? '' : String(c);
    };
    var looksLikeNumber = function (v) { return /^\+?\d[\d ]{6,15}$/.test(v); };
    function table(opts) {
      doc.autoTable(Object.assign({
        startY: y, margin: { left: M, right: M, bottom: H - BOTTOM + 4, top: M }, theme: 'plain', tableWidth: CW,
        styles: { font: 'helvetica', fontSize: 8, textColor: C.text, fillColor: C.surface, lineColor: C.line, lineWidth: 0.5,
          cellPadding: { top: 3.5, bottom: 3.5, left: 6, right: 6 }, overflow: 'linebreak', valign: 'top' },
        alternateRowStyles: { fillColor: C.zebra }
      }, opts));
      y = doc.lastAutoTable.finalY + 2;
    }
    function toneOf(c) { return c && typeof c === 'object' && c.tag ? (TONE[c.tone] || TONE.muted)[1] : null; }

    // ---- letterhead: the app's splash -- logo, mint wordmark, confidential pill, gradient rule
    doc.setFillColor(C.surface); doc.setDrawColor(C.lineStrong); doc.setLineWidth(0.6); doc.rect(M, y, CW, 66, 'FD');
    if (logo) { try { doc.addImage(logo, 'JPEG', M + 10, y + 9, 48, 48); } catch (e) { /* a bad logo never blocks the report */ } }
    doc.setFont('helvetica', 'bold'); doc.setFontSize(22); doc.setTextColor(C.mint);
    doc.text('TRINETRA', M + 68, y + 32, { charSpace: 4 });
    doc.setFont('courier', 'normal'); doc.setFontSize(7); doc.setTextColor(C.text2);
    doc.text('AI CDR ANALYZER  |  INTELLIGENCE REPORT', M + 68, y + 46, { charSpace: 1.4 });
    doc.setDrawColor(C.bad); doc.setFillColor(TONE.bad[0]); doc.setLineWidth(0.8);
    doc.roundedRect(M + CW - 104, y + 18, 92, 15, 7.5, 7.5, 'FD');
    doc.setFont('courier', 'normal'); doc.setFontSize(8); doc.setTextColor(TONE.bad[1]);
    doc.text('CONFIDENTIAL', M + CW - 58, y + 28.5, { align: 'center', charSpace: 1 });
    doc.setFontSize(6.5); doc.setTextColor(C.text3); doc.text('POLICE / LEA ONLY', M + CW - 58, y + 45, { align: 'center' });
    y += 66;
    gradBar(y, 2.4);
    y += 14;

    // ---- title + request panel
    doc.setFont('courier', 'normal'); doc.setFontSize(8); doc.setTextColor(C.text2);
    doc.text(t(String(model.title || 'Lookup report').toUpperCase()), M, y + 6, { charSpace: 1.4 });
    var q = wrap(model.subtitle || model.query || '', CW, 16, 'courier', 'normal');
    doc.setTextColor(C.text); doc.text(q, M, y + 24);
    y += 24 + (q.length - 1) * 17 + 8;
    var metaRows = [['Report ID', meta.reportId], ['Query', model.query]];
    if ((model.sources || []).length) metaRows.push(['Sources', model.sources.join('  |  ')]);
    metaRows.push(['Case / purpose', meta.caseRef || '-']);
    if (meta.generatedBy) metaRows.push(['Report Generated By', meta.generatedBy]);
    metaRows.push(['Generated', (meta.generatedAt || '') + '  |  session ' + (meta.sessionId || '-')]);
    var metaTop = y;
    table({ body: metaRows.map(function (r) { return [t(String(r[0]).toUpperCase()), t(r[1])]; }), alternateRowStyles: {},
      styles: { font: 'courier', fontSize: 8, textColor: C.text, fillColor: C.surface, lineColor: C.line, lineWidth: 0.5,
        cellPadding: { top: 3, bottom: 3, left: 9, right: 6 } },
      columnStyles: { 0: { cellWidth: 122, textColor: C.text2, fontSize: 7 } },
      didParseCell: function (d) { if (d.row.index === 1 && d.column.index === 1) d.cell.styles.textColor = C.mint; } });
    if (doc.internal.getCurrentPageInfo().pageNumber === 1) { doc.setFillColor(C.mint); doc.rect(M, metaTop, 3, y - 2 - metaTop, 'F'); }

    // ---- the report blocks
    (model.blocks || []).forEach(function (b) {
      if (!b || typeof b !== 'object') return;
      if (b.type === 'heading') {
        var l2 = b.level === 2, size = l2 ? 10 : 12, tw = tagsWidth(b.tags);
        var lines = wrap(b.text, CW - 22 - tw, size, 'helvetica', 'bold');
        var h = lines.length * (size + 3) + (l2 ? 10 : 14);
        ensure(h + 18);
        y += l2 ? 8 : 14;
        if (!l2) { gradBar(y, 1.6); y += 1.6; }
        doc.setFillColor(l2 ? C.surface : C.raised); doc.setDrawColor(l2 ? C.line : C.lineStrong); doc.setLineWidth(0.6);
        doc.rect(M, y, CW, h, 'FD');
        if (l2) { doc.setFillColor(C.blue); doc.rect(M, y, 3, h, 'F'); }
        doc.setFont('helvetica', 'bold'); doc.setFontSize(size); doc.setTextColor(C.text);
        doc.text(lines, M + 10, y + (l2 ? 5 : 7) + size);
        var xr = M + CW - 8;
        (b.tags || []).slice().reverse().forEach(function (g) { xr = pill(g.text, g.tone, xr, y + h / 2); });
        y += h + 2;
      } else if (b.type === 'kv') {
        var rows = (b.rows || []).filter(function (r) { return r && r[1] !== '' && r[1] != null; });
        if (!rows.length) return;
        label(b.title);
        table({ body: rows.map(function (r) { return [t(String(r[0]).toUpperCase()), t(cellText(r[1]))]; }),
          columnStyles: { 0: { cellWidth: CW * 0.3, font: 'courier', fontSize: 7, textColor: C.text2 } },
          didParseCell: function (d) {
            if (d.column.index === 1 && looksLikeNumber(String(d.cell.raw))) { d.cell.styles.font = 'courier'; d.cell.styles.textColor = C.blueStrong; }
          } });
      } else if (b.type === 'table' || b.type === 'timeline') {   // the holders bar prints as its table
        if (!(b.rows || []).length) return;
        label(b.title);
        table({ head: [(b.head || []).map(function (x) { return t(String(x).toUpperCase()); })],
          body: b.rows.map(function (r) { return r.map(function (c) { return t(cellText(c)); }); }),
          headStyles: { fillColor: C.raised, textColor: C.mint, font: 'courier', fontStyle: 'bold', fontSize: 6.5, lineColor: C.mint, lineWidth: { bottom: 0.8 } },
          styles: { font: 'helvetica', fontSize: 7.5, textColor: C.text, fillColor: C.surface, lineColor: C.line, lineWidth: 0.5,
            cellPadding: { top: 3, bottom: 3, left: 4, right: 4 }, overflow: 'linebreak', valign: 'top' },
          didParseCell: function (d) {
            if (d.section !== 'body') return;
            var raw = b.rows[d.row.index] && b.rows[d.row.index][d.column.index], tone = toneOf(raw);
            if (tone) { d.cell.styles.textColor = tone; d.cell.styles.font = 'courier'; }
            else if (looksLikeNumber(cellText(raw))) { d.cell.styles.font = 'courier'; d.cell.styles.textColor = C.blueStrong; }
          } });
      } else if (b.type === 'note') {
        var c = TONE[b.tone] || TONE.info, nl = wrap(b.text, CW - 22, 8.5, 'helvetica', 'normal'), nh = nl.length * 11 + 10;
        ensure(nh + 8);
        y += 6;
        doc.setFillColor(c[0]); doc.setDrawColor(c[2]); doc.setLineWidth(0.6); doc.rect(M, y, CW, nh, 'FD');
        doc.setFillColor(c[1]); doc.rect(M, y, 3, nh, 'F');
        doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5); doc.setTextColor(c[1]); doc.text(nl, M + 10, y + 14);
        y += nh + 2;
      } else if (b.type === 'map') {
        label('Map');
        var ml = wrap(b.label || '', CW - 16, 8.5, 'helvetica', 'normal');
        ensure(ml.length * 11 + 22);
        doc.setFillColor(C.surface); doc.setDrawColor(C.line); doc.rect(M, y, CW, ml.length * 11 + 20, 'FD');
        doc.setTextColor(C.text); doc.text(ml, M + 8, y + 13);
        doc.setFont('helvetica', 'normal'); doc.setFontSize(8); doc.setTextColor(C.blue);
        doc.textWithLink(t(b.linkText || 'Open sector map'), M + 8, y + ml.length * 11 + 14, { url: String(b.link || '') });
        y += ml.length * 11 + 22;
      }
    });

    // ---- closing notice: the disclaimer is always the last thing on the page (user requirement, 2026-10-12)
    var dl = wrap(TRN.DISCLAIMER, CW - 22, 8, 'helvetica', 'bold'), dh = dl.length * 10.5 + 12;
    ensure(dh + 34);
    y += 16;
    gradBar(y, 1);
    doc.setFont('courier', 'normal'); doc.setFontSize(6.8); doc.setTextColor(C.text3);
    doc.text(t('Report ' + (meta.reportId || '') + '. Source records can be incomplete or wrong -- verify before acting on them.'), M, y + 12);
    y += 18;
    doc.setFillColor(TONE.bad[0]); doc.setDrawColor(C.bad); doc.setLineWidth(0.8); doc.rect(M, y, CW, dh, 'FD');
    doc.setFillColor(C.bad); doc.rect(M, y, 3, dh, 'F');
    doc.setFont('helvetica', 'bold'); doc.setFontSize(8); doc.setTextColor('#ffb3b9'); doc.text(dl, M + 10, y + 14);
    return doc.output('blob');
  }

  return { build: build, text: t };
})();
