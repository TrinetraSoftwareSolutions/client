/*
 * Lbs.html -- pure logic, no DOM and no network (tools/test_lbs.js runs it in Node):
 *   LBS.parse(text)        operator LBS (live-location) replies pasted as text -> { records, unknown }
 *   LBS.cellQueries(recs)  unique cell IDs to send to the Cell ID API
 *
 * Formats (see memory lbs_location_formats): Airtel "MOB / L. Act. / CGI ...", Vi "MSISDN / Phone / Last Activity"
 * (multi-line OR run together on one line), BSNL "Location of <no> TOWER:... CELLID:..." and
 * "Location Failed for <no> ... FULL:{json}", Jio "MSISDN / IMSI / IMEI / LBS Dttm ...; "A|C|E"".
 *
 * record: { operator, msisdn, status: 'located'|'last_known'|'not_located', time ('YYYY-MM-DD HH:MM:SS' or ''),
 *   timeRaw, lbsType, fixKind: 'handset'|'sector'|'tower'|'cell'|'estimate'|'last_cell'|'', lat, lng, accuracyM,
 *   coordIssue, cellQuery, towerName, cellAddress, imei, tac, imsi, vlr, phoneState, subscriberState,
 *   switchedOffAt, ageMin, remarks, requestId, operatorText, circleText }
 */
var LBS = (function () {

  // ------------------------------------------------------------ helpers

  function g(re, s) { var m = re.exec(s); return m ? String(m[1]).trim() : ''; }
  function num(s) { var n = parseFloat(s); return isFinite(n) ? n : null; }
  // Operators send the number with 91 in front; the rest of the console works on 10 digits
  function msisdn10(s) { s = String(s || '').replace(/\D/g, ''); return s.length === 12 && s.indexOf('91') === 0 ? s.slice(2) : s; }
  function cleanImei(s) { s = String(s || '').replace(/\D/g, ''); return s.length >= 14 ? s : ''; }

  // India's bounding box, slightly padded. Operators do send corrupt values (a Vi reply had Long.100289).
  function inIndia(lat, lng) { return lat !== null && lng !== null && lat >= 6 && lat <= 37.5 && lng >= 68 && lng <= 97.5; }

  var MON = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function iso(y, mo, d, h, mi, s) {
    if (!(mo >= 1 && mo <= 12 && d >= 1 && d <= 31 && h >= 0 && h <= 23)) return '';
    return y + '-' + pad(mo) + '-' + pad(d) + ' ' + pad(h) + ':' + pad(mi) + ':' + pad(s);
  }

  /*
   * "a/b/yyyy" dates: Vi sends both day-first ("07/10/2026 20:06:47", 24-hour) and US month-first
   * ("10/16/2026 8:41:00 AM", 12-hour) in the same feed. Returns [month, day], or null when it can't tell.
   * a, b: the two numbers before the year; hasAmPm: the time carried AM/PM.
   */
  function slashMonthDay(a, b, hasAmPm) {
    if (a > 12 && b <= 12) return [b, a];          // only day-first fits
    if (b > 12 && a <= 12) return [a, b];          // only month-first fits
    if (a > 12 || b > 12) return null;             // neither fits: not a date
    if (hasAmPm) return [a, b];                    // 12-hour time only comes with Vi's US-style month-first dates
    return [b, a];                                 // the standard: dd/mm/yyyy, 24-hour
  }

  // 'YYYY-MM-DD HH:MM:SS' (kept internally so records sort as text) -> 'dd-mm-yyyy HH:MM:SS' for reports
  function showTime(t) {
    var m = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}:\d{2}:\d{2})$/.exec(t || '');
    return m ? m[3] + '-' + m[2] + '-' + m[1] + ' ' + m[4] : (t || '');
  }

  // Every time format seen in the replies -> 'YYYY-MM-DD HH:MM:SS' (local time as sent), '' if unreadable
  function parseTime(raw) {
    var s = String(raw || '').trim(), m;
    if (!s) return '';
    if ((m = /^(\d{4})-(\d{1,2})-(\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?/.exec(s)))             // BSNL 2026-10-10 14:43:58
      return iso(+m[1], +m[2], +m[3], +m[4], +m[5], +(m[6] || 0));
    if ((m = /^(\d{1,2})-([A-Za-z]{3})-(\d{4}) (\d{1,2}):(\d{2})(?::(\d{2}))?/.exec(s)))           // Jio 06-Oct-2026 22:59:54
      return iso(+m[3], MON[m[2].toLowerCase()] || 0, +m[1], +m[4], +m[5], +(m[6] || 0));
    if ((m = /^(\d{1,2})-(\d{1,2})-(\d{4}) (\d{1,2}):(\d{2})(?::(\d{2}))?/.exec(s)))               // Airtel/Vi 16-10-2026 08:06:26
      return iso(+m[3], +m[2], +m[1], +m[4], +m[5], +(m[6] || 0));
    if ((m = /^(\d{1,2})\/(\d{1,2})\/(\d{4}) (\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AaPp][Mm])?/.exec(s))) { // Vi slashes
      var h = +m[4], ap = m[7] ? m[7].toUpperCase() : '';
      if (ap === 'PM' && h < 12) h += 12;
      if (ap === 'AM' && h === 12) h = 0;
      var md = slashMonthDay(+m[1], +m[2], !!ap);
      return md ? iso(+m[3], md[0], md[1], h, +m[5], +(m[6] || 0)) : '';
    }
    return '';
  }

  // What the operator's point actually is, per operator and LBS type (checked against our tower DB):
  //   Airtel A = handset fix, C = a point along the sector azimuth 0.3-1.2 km from the mast;
  //   Vi A = handset, C = cell-based; BSNL = the tower itself; Jio A = handset (UE reported),
  //   C = exactly the tower, E = network estimate (51-330 m deviation).
  function fixKindOf(op, type) {
    if (op === 'BSNL') return 'tower';
    if (type === 'A') return 'handset';
    if (op === 'AIRTEL' && type === 'C') return 'sector';
    if (op === 'JIO' && type === 'C') return 'tower';
    if (op === 'JIO' && type === 'E') return 'estimate';
    if (type === 'C') return 'cell';
    return '';
  }

  // ------------------------------------------------------------ splitting

  var VI_LABELS = /(Phone |Last Activity|Cell ID Address|Cell ID |IMEI |IMSI |VLR ID |Circle |Lat\.|http|LBS Type:|LBS Remarks:|Request ID:)/g;
  var VI_ONE_LINE = /^(Textra VI-CELLOC.*?)?MSISDN \d+Phone/;

  function isOneLiner(line) {
    return line.indexOf('Location of ') === 0 || line.indexOf('Location Failed for ') === 0 || VI_ONE_LINE.test(line);
  }
  function startsReply(line) { return /^(MOB|MSISDN) \d{10,}/.test(line); }

  // Text -> one array of lines per reply. Blank lines usually separate replies, but pasted text often loses
  // them, so a new "MOB"/"MSISDN" line also starts a new reply.
  function split(text) {
    var lines = String(text || '').replace(/\r\n?/g, '\n').replace(/[ �​]/g, ' ').split('\n');
    var chunks = [], cur = [];
    function flush() { if (cur.length) chunks.push(cur); cur = []; }
    lines.forEach(function (raw) {
      var line = raw.replace(/\s+$/, '').replace(/^\s+/, '');
      if (!line) { flush(); return; }
      if (/^Textra [A-Z-]+$/.test(line)) { flush(); return; }                 // SMS sender header ("Textra AL-LEALOC-S")
      if (isOneLiner(line)) { flush(); chunks.push([line]); return; }
      if (startsReply(line) && cur.some(startsReply)) flush();
      cur.push(line);
    });
    flush();
    return chunks;
  }

  // ------------------------------------------------------------ per-operator parsers

  function bsnlOk(b) {
    var r = { operator: 'BSNL', msisdn: g(/^Location of (\d+)/, b) };
    r.towerName = g(/TOWER:"?(.*?)"?\s+CELLID:/, b);
    r.cellQuery = g(/CELLID:(\S+)/, b);
    var m = /LAT(?: LONG)?:\s*([\d.]+)\s*,\s*([\d.]+)/.exec(b);
    if (m) { r.lat = num(m[1]); r.lng = num(m[2]); }
    r.ageMin = g(/AOL:(\d+)/, b);                                             // age of location, minutes
    r.imsi = g(/IMSI:(\d+)/, b);
    r.imei = g(/IMEI:(\d+)/, b);
    r.vlr = g(/VLR:(\d+)/, b);
    r.timeRaw = g(/TS:([\d\- :]+?)\s+Operator/, b);
    r.operatorText = g(/Operator:(.*)$/, b);
    return r;
  }

  function bsnlFail(b) {
    var r = { operator: 'BSNL', msisdn: g(/^Location Failed for (\d+)/, b) };
    r.remarks = g(/Error:(.*?)(?: Hint:|$)/, b);
    var hint = g(/Hint: (.*?)(?: FULL:|$)/, b);
    if (hint) r.remarks += (r.remarks ? ' -- ' : '') + hint;
    var m = /FULL:(\{.*\})/.exec(b);
    if (m) {
      try {
        var j = JSON.parse(m[1]);
        r.timeRaw = j.TimeStamp || '';
        r.vlr = j.vlr || '';
        r.subscriberState = j.subscriberState || '';
        r.imei = j.imei || '';
      } catch (e) { /* keep what the plain text gave */ }
    }
    // "CGI Query Failed <no> 404-72-7282-0": the LAC the phone was last registered in, cell 0
    r.cellQuery = g(/CGI Query Failed \d+ (\d{3}-\d{2,3}-\d+-\d+)/, b);
    return r;
  }

  function vi(lines) {
    var b = lines.length === 1
      ? lines[0].replace(/^Textra VI-CELLOC.*?Circle :/, '').replace(VI_LABELS, '\n$1').trim()
      : lines.join('\n');
    var r = { operator: 'VI', msisdn: g(/^MSISDN (\d+)/m, b) };
    r.phoneState = g(/^Phone (.*)$/m, b);
    r.timeRaw = g(/^Last Activity (.+)$/m, b);
    r.cellQuery = g(/^Cell ID (\d{3}-\d{2,3}-[\d-]+)\s*$/m, b);
    r.cellAddress = g(/^Cell ID Address (.+)$/m, b);
    if (r.cellAddress === 'N/A') r.cellAddress = '';
    r.imei = g(/^IMEI (\S+)/m, b);
    r.imsi = g(/^IMSI (\d+)/m, b);
    r.vlr = g(/^VLR ID (\d+)/m, b);
    r.circleText = g(/^Circle (.+)$/m, b);
    r.lbsType = g(/^LBS Type:\s*(\w)/m, b);
    r.remarks = g(/^LBS Remarks:\s*(.+)$/m, b);
    r.requestId = g(/^Request ID:\s*(\d+)/m, b);
    var m = /Lat\.\s*([\d.]+)\s*,\s*Long\.\s*([\d.]+)/.exec(b);
    if (m) { r.lat = num(m[1]); r.lng = num(m[2]); }
    return r;
  }

  function jio(b) {
    var r = { operator: 'JIO', msisdn: g(/^MSISDN (\d+)/m, b) };
    r.imsi = g(/^IMSI (\d+)/m, b);
    r.imei = g(/^IMEI (\d+)/m, b);
    r.timeRaw = g(/^LBS Dttm ([^;\n]+)/m, b);
    r.lbsType = g(/^LBS Dttm [^;\n]+;\s*"(\w)"/m, b);
    r.cellQuery = g(/^Cell ID (\S+)/m, b);
    r.requestId = g(/^Req ID:\s*(\d+)/m, b);
    r.accuracyM = num(g(/^Deviation[^:]*:\s*([\d.]+)/m, b));
    r.switchedOffAt = g(/^Subscriber Switched off \/ Time:\s*(.+)$/m, b);
    var m = /^Lat ([\d.]+)\s*\nLong ([\d.]+)/m.exec(b);
    if (m) { r.lat = num(m[1]); r.lng = num(m[2]); }
    m = /Cellid Lat\/long\s*:\s*([\d.]+)\s*\/\s*([\d.]+)/.exec(b);
    if (m && r.lat == null) { r.lat = num(m[1]); r.lng = num(m[2]); r.lastCell = true; }
    if (/^Last Cell ID/m.test(b) && !r.lastCell) r.lastCellOnly = true;
    return r;
  }

  function airtel(b) {
    var r = { operator: 'AIRTEL', msisdn: g(/^MOB (\d+)/m, b) };
    r.timeRaw = g(/^L\. Act\.[ \t]*(.*)$/m, b);
    r.cellQuery = g(/^CGI (\S+)/m, b);
    r.vlr = g(/^VLR (\d+)/m, b);
    r.imei = g(/^IMEI (\d+)/m, b);
    r.imsi = g(/^IMSI (\d+)/m, b);
    r.lbsType = g(/^LBS Type:\s*(\w)/m, b);
    r.remarks = g(/^Remarks:\s*(.+)$/m, b);
    r.requestId = g(/^Request ID:\s*(\d+)/m, b);
    var m = /^Lat ([\d.]+)\s*\nLong ([\d.]+)/m.exec(b);
    if (m) { r.lat = num(m[1]); r.lng = num(m[2]); }
    return r;
  }

  function parseChunk(lines) {
    var b = lines.join('\n');
    if (b.indexOf('Location of ') === 0) return bsnlOk(b);
    if (b.indexOf('Location Failed for ') === 0) return bsnlFail(b);
    if (VI_ONE_LINE.test(b) || /^Circle IDEA/m.test(b) || /^Last Activity /m.test(b)) return vi(lines);
    if (/^LBS Dttm /m.test(b)) return jio(b);
    if (/^MOB \d+/m.test(b)) return airtel(b);
    return null;
  }

  // Raw per-operator fields -> the one record shape
  function finish(r) {
    var out = {
      operator: r.operator, msisdn: msisdn10(r.msisdn), timeRaw: r.timeRaw || '', time: parseTime(r.timeRaw),
      lbsType: (r.lbsType || '').toUpperCase(), lat: null, lng: null, accuracyM: r.accuracyM == null ? null : r.accuracyM,
      coordIssue: '', cellQuery: r.cellQuery || '', towerName: r.towerName || '', cellAddress: r.cellAddress || '',
      imei: cleanImei(r.imei), tac: '', imsi: r.imsi || '', vlr: msisdn10(r.vlr), phoneState: r.phoneState || '',
      subscriberState: r.subscriberState || '', switchedOffAt: parseTime(r.switchedOffAt) || r.switchedOffAt || '',
      ageMin: r.ageMin === '' || r.ageMin == null ? null : +r.ageMin, remarks: r.remarks || '',
      requestId: r.requestId || '', operatorText: r.operatorText || '', circleText: r.circleText || ''
    };
    out.tac = out.imei ? out.imei.slice(0, 8) : '';
    if (r.lat != null || r.lng != null) {
      if (inIndia(r.lat, r.lng)) { out.lat = r.lat; out.lng = r.lng; }
      else out.coordIssue = 'Operator sent unusable coordinates (' + r.lat + ', ' + r.lng + ')';
    }
    out.fixKind = r.lastCell ? 'last_cell' : (out.lat != null ? fixKindOf(out.operator, out.lbsType) : '');
    out.status = out.lat != null && !r.lastCell ? 'located'
      : (out.lat != null || out.cellQuery ? 'last_known' : 'not_located');
    return out;
  }

  // ------------------------------------------------------------ public

  function parse(text) {
    var records = [], unknown = [];
    split(text).forEach(function (lines) {
      var r = parseChunk(lines);
      if (r && r.msisdn) records.push(finish(r));
      else unknown.push(lines.join('\n'));
    });
    return { records: records, unknown: unknown };
  }

  function cellQueries(records) {
    var seen = {}, out = [];
    (records || []).forEach(function (r) {
      if (r.cellQuery && !seen[r.cellQuery]) { seen[r.cellQuery] = 1; out.push(r.cellQuery); }
    });
    return out;
  }

  // ------------------------------------------------------------ enrichment
  //
  // lookupPlan(records) -> the deduplicated API lookups the replies need (one per cell, number/VLR series, TAC);
  // the page sends them through the audited lookup_many action (max 30 per request) and hands the results,
  // in plan order, to enrich(records, plan, results).

  // IMSI MCC-MNC -> SIM home circle/operator. Same rows as Google_Cell_ID_API's MCC_MNC_TABLE / MCC_MNC_ALIASES
  // (tools/test_lbs.js fails if the two drift apart).
  var MCC_MNC_TABLE = [
    ['404','00','Haryana','VI'], ['404','01','Delhi','VI'], ['404','02','Punjab','AIRTEL'], ['404','03','Himachal Pradesh','AIRTEL'],
    ['404','05','Gujarat','VI'], ['404','07','Andhra Pradesh','VI'], ['404','10','Delhi','AIRTEL'], ['404','14','Punjab','VI'],
    ['404','15','Uttar Pradesh East','VI'], ['404','15','Uttar Pradesh West','VI'], ['404','16','North East','AIRTEL'], ['404','19','Kerala','VI'],
    ['404','20','Mumbai','VI'], ['404','22','Maharashtra','VI'], ['404','30','Kolkata','VI'], ['404','31','Kolkata','AIRTEL'],
    ['404','34','Haryana','BSNL'], ['404','38','Assam','BSNL'], ['404','40','Chennai','AIRTEL'], ['404','43','Tamil Nadu','VI'],
    ['404','44','Karnataka','VI'], ['404','45','Karnataka','AIRTEL'], ['404','49','Andhra Pradesh','AIRTEL'], ['404','51','Himachal Pradesh','BSNL'],
    ['404','53','Punjab','BSNL'], ['404','54','Uttar Pradesh West','BSNL'], ['404','55','Uttar Pradesh East','BSNL'], ['404','57','Gujarat','BSNL'],
    ['404','58','Madhya Pradesh','BSNL'], ['404','59','Rajasthan','BSNL'], ['404','60','Rajasthan','VI'], ['404','62','Jammu & Kashmir','BSNL'],
    ['404','64','Chennai','BSNL'], ['404','66','Maharashtra','BSNL'], ['404','68','Delhi','MTNL'], ['404','69','Mumbai','MTNL'],
    ['404','70','Rajasthan','AIRTEL'], ['404','71','Karnataka','BSNL'], ['404','72','Kerala','BSNL'], ['404','73','Andhra Pradesh','BSNL'],
    ['404','74','West Bengal','BSNL'], ['404','79','West Bengal','BSNL'], ['404','75','Bihar','BSNL'], ['404','76','Odisha','BSNL'],
    ['404','77','North East','BSNL'], ['404','78','Madhya Pradesh','VI'], ['404','80','Tamil Nadu','BSNL'], ['404','81','Kolkata','BSNL'],
    ['404','82','Himachal Pradesh','VI'], ['404','84','Chennai','VI'], ['404','90','Maharashtra','AIRTEL'], ['404','92','Mumbai','AIRTEL'],
    ['404','93','Madhya Pradesh','AIRTEL'], ['404','94','Tamil Nadu','AIRTEL'], ['404','95','Kerala','AIRTEL'], ['404','96','Haryana','AIRTEL'],
    ['404','97','Uttar Pradesh West','AIRTEL'], ['404','98','Gujarat','AIRTEL'], ['404','46','Kerala','VI'], ['404','11','Delhi','VI'],
    ['404','04','Delhi','VI'], ['404','41','Delhi','VI'], ['404','42','Delhi','VI'], ['404','56','Delhi','VI'],
    ['404','15','Delhi','VI'], ['404','13','Andhra Pradesh','VI'], ['404','75','Andhra Pradesh','VI'], ['404','70','Andhra Pradesh','VI'],
    ['404','22','Mumbai','VI'], ['404','27','Maharashtra','VI'], ['404','73','West Bengal','BSNL'], ['404','71','West Bengal','BSNL'],
    ['404','89','Uttar Pradesh East','VI'], ['404','38','North East','BSNL'], ['404','88','Punjab','VI'], ['404','01','Haryana','VI'],
    ['404','12','Haryana','VI'], ['404','41','Haryana','VI'], ['404','24','Gujarat','VI'], ['405','754','Himachal Pradesh','VI'],
    ['404','56','Uttar Pradesh West','VI'], ['405','66','Uttar Pradesh West','VI'], ['404','11','Uttar Pradesh West','VI'], ['404','74','Kolkata','BSNL'],
    ['404','87','Rajasthan','VI'], ['405','840','Kolkata','VI'], ['404','80','Chennai','BSNL'], ['404','43','Chennai','VI'],
    ['405','852','Chennai','VI'], ['404','30','West Bengal','VI'], ['404','86','Karnataka','VI'], ['405','51','West Bengal','AIRTEL'],
    ['405','52','Bihar','AIRTEL'], ['405','53','Odisha','AIRTEL'], ['405','54','Uttar Pradesh East','AIRTEL'], ['405','55','Jammu & Kashmir','AIRTEL'],
    ['405','56','Assam','AIRTEL'], ['405','67','West Bengal','VI'], ['405','70','Bihar','VI'], ['405','750','Jammu & Kashmir','VI'],
    ['405','751','Assam','VI'], ['405','751','North East','VI'], ['405','752','Bihar','VI'], ['405','753','Odisha','VI'],
    ['405','755','North East','VI'], ['405','755','Assam','VI'], ['405','756','Madhya Pradesh','VI'], ['405','799','Mumbai','VI'],
    ['405','845','Assam','VI'], ['405','846','Jammu & Kashmir','VI'], ['405','848','Kolkata','VI'], ['405','848','West Bengal','VI'],
    ['405','849','North East','VI'], ['405','850','Odisha','VI'], ['405','853','West Bengal','VI'], ['405','840','West Bengal','JIO'],
    ['405','854','Andhra Pradesh','JIO'], ['405','855','Assam','JIO'], ['405','856','Bihar','JIO'], ['405','856','Jharkhand','JIO'],
    ['405','857','Gujarat','JIO'], ['405','858','Haryana','JIO'], ['405','859','Himachal Pradesh','JIO'], ['405','860','Jammu & Kashmir','JIO'],
    ['405','861','Karnataka','JIO'], ['405','862','Kerala','JIO'], ['405','863','Chattisgarh','JIO'], ['405','863','Madhya Pradesh','JIO'],
    ['405','864','Maharashtra','JIO'], ['405','865','North East','JIO'], ['405','866','Odisha','JIO'], ['405','867','Punjab','JIO'],
    ['405','868','Rajasthan','JIO'], ['405','869','Tamil Nadu','JIO'], ['405','870','Uttar Pradesh West','JIO'], ['405','871','Uttar Pradesh East','JIO'],
    ['405','872','Delhi','JIO'], ['405','873','Kolkata','JIO'], ['405','874','Mumbai','JIO']
  ];
  var MCC_MNC_ALIASES = { '405-05': '404-05' };
  var MCC_INDEX = {};
  MCC_MNC_TABLE.forEach(function (r) { (MCC_INDEX[r[0] + '-' + r[1]] = MCC_INDEX[r[0] + '-' + r[1]] || []).push({ circle: r[2], operator: r[3] }); });

  function imsiHome(imsi) {
    imsi = String(imsi || '').replace(/\D/g, '');
    if (imsi.length < 6) return null;
    var mcc = imsi.substring(0, 3);
    var keys = [mcc + '-' + imsi.substring(3, 6), mcc + '-' + imsi.substring(3, 5)];
    for (var i = 0; i < keys.length; i++) {
      var k = MCC_MNC_ALIASES[keys[i]] || keys[i];
      if (MCC_INDEX[k]) return { circle: MCC_INDEX[k][0].circle, operator: MCC_INDEX[k][0].operator, mccMnc: keys[i] };
    }
    return null;
  }

  // The APIs spell circles and operators differently ("Uttar Pradesh (East)" / "Uttar Pradesh East",
  // "Jammu and Kashmir" / "Jammu & Kashmir", "Vi" / "VI"), so compare normalised keys, never the raw text.
  // Chennai, Jharkhand and Chhattisgarh are inside the Tamil Nadu, Bihar and Madhya Pradesh service areas.
  var SAME_AREA = { chennai: 'tamilnadu', jharkhand: 'bihar', chattisgarh: 'madhyapradesh', chhattisgarh: 'madhyapradesh' };
  function circleKey(c) {
    var k = String(c || '').toLowerCase().replace(/&|\band\b/g, '').replace(/[^a-z]/g, '');
    return SAME_AREA[k] || k;
  }
  function opKey(o) {
    var k = String(o || '').toLowerCase().replace(/[^a-z]/g, '');
    if (/^(vi|vodafone|idea|vodafoneidea)/.test(k)) return 'vi';
    if (/airtel/.test(k)) return 'airtel';
    if (/jio/.test(k)) return 'jio';
    return k;
  }

  // Operators whose subscribers moved WITHOUT porting: Tata Teleservices' mobile business (2019) and
  // Telenor/Uninor (2018) merged into Airtel. A number from their series on an Airtel SIM is not a port.
  var MERGED_INTO = { tatateleservices: 'airtel', tatadocomo: 'airtel', uninor: 'airtel', telenor: 'airtel' };

  function lookupPlan(records) {
    var plan = [], seen = {};
    function add(key, apiId, args, label) {
      if (seen[key]) return;
      seen[key] = 1;
      plan.push({ key: key, apiId: apiId, fn: 'adminTestLookup', args: args, label: label });
    }
    (records || []).forEach(function (r) {
      if (r.cellQuery) add('cell:' + r.cellQuery, 'CELL_ID', ['', '', r.cellQuery], 'Cell tower (LBS)');
      if (/^[6-9]\d{9}$/.test(r.msisdn)) add('mc:' + r.msisdn, 'MOBILE_CIRCLE', [r.msisdn], 'Number series (LBS)');
      if (/^[6-9]\d{9}$/.test(r.vlr)) add('mc:' + r.vlr, 'MOBILE_CIRCLE', [r.vlr], 'VLR series (LBS)');
      if (r.tac) add('tac:' + r.tac, 'IMEI', [r.tac], 'Device (LBS)');
    });
    return plan;
  }

  // How far the operator's point may sit from our tower position for the cell, by what the point is (km).
  // tower: BSNL / Jio C report the tower itself (ours measured 0.00-0.02 km away); sector: Airtel C lies
  // 0.3-1.2 km out along the azimuth; handset / estimate / cell-based fixes: anywhere in the cell's reach.
  var EXPECT_KM = { tower: 0.5, last_cell: 0.5, sector: 2, handset: 10, estimate: 10, cell: 10 };
  var SECTOR_MAX_OFF_DEG = 45;

  function kmBetween(a, b, c, d) {
    var r = Math.PI / 180, x = Math.pow(Math.sin((c - a) * r / 2), 2) +
      Math.cos(a * r) * Math.cos(c * r) * Math.pow(Math.sin((d - b) * r / 2), 2);
    return 12742 * Math.asin(Math.sqrt(x));
  }
  function bearing(a, b, c, d) {
    var r = Math.PI / 180, y = Math.sin((d - b) * r) * Math.cos(c * r),
      x = Math.cos(a * r) * Math.sin(c * r) - Math.sin(a * r) * Math.cos(c * r) * Math.cos((d - b) * r);
    return (Math.atan2(y, x) / r + 360) % 360;
  }
  function round(x, n) { var p = Math.pow(10, n); return Math.round(x * p) / p; }

  function resultValue(res) {
    if (!res) return { error: 'not looked up' };
    if (!res.ok) return { error: res.error || 'lookup failed' };
    var v = res.result;
    if (typeof v === 'string') { try { v = JSON.parse(v); } catch (e) { return { error: 'unreadable answer' }; } }
    return v || {};
  }

  function cellOf(v) {
    if (v.error) return { found: false, error: v.error };
    var h = (v.results || [])[0];
    if (!h || h.latitude == null || h.latitude === '') return { found: false };
    var az = h.azimuth === null || h.azimuth === '' || h.azimuth === undefined ? null : Number(h.azimuth);
    return { found: true, lat: Number(h.latitude), lng: Number(h.longitude), azimuth: isFinite(az) ? az : null,
      address: h.address || '', matchType: h.matchType || 'exact', approximate: !!h.approximate,
      key: h.matchedCgiKey || h.storedKey || h.cgiKey || '', areaRadiusKm: h.areaRadiusKm == null ? null : h.areaRadiusKm,
      areaRadiusMaxKm: h.areaRadiusMaxKm == null ? null : h.areaRadiusMaxKm, operator: h.operator || '', circle: h.circle || '' };
  }

  function circleOf(v, code) {
    if (v.error || !v.results) return null;
    var e = v.results[code];
    return e && e.circle ? { circle: e.circle, operator: e.operator || '', series: e.series || '' } : null;
  }

  function deviceOf(v) {
    if (v.error) return null;
    var d = (v.results || [])[0];
    if (!d) return null;
    return { brand: d.brand || '', manufacturer: d.manufacturer || '', deviceType: d.deviceType || '', os: d.os || '' };
  }

  // operator point vs our tower for the same cell
  function distanceCheck(r) {
    var c = r.cell;
    if (r.lat == null) return { verdict: 'no_point' };
    if (!c || !c.found) return { verdict: 'no_tower' };
    var km = round(kmBetween(r.lat, r.lng, c.lat, c.lng), 2);
    var out = { km: km };
    if (c.matchType === 'lac_area') {
      out.limitKm = c.areaRadiusMaxKm || c.areaRadiusKm || 10;
      out.verdict = km <= out.limitKm ? 'ok' : 'far';
      out.note = 'Cell not in our database; compared with its LAC area';
      return out;
    }
    out.limitKm = EXPECT_KM[r.fixKind] || 10;
    out.verdict = km <= out.limitKm ? 'ok' : 'far';
    if (r.fixKind === 'sector' && c.azimuth !== null && km >= 0.1) {
      var off = Math.abs(((bearing(c.lat, c.lng, r.lat, r.lng) - c.azimuth) + 540) % 360 - 180);
      out.bearingOffDeg = Math.round(off);
      if (off > SECTOR_MAX_OFF_DEG && out.verdict === 'ok') { out.verdict = 'off_axis'; }
    }
    if (out.verdict === 'far') {
      out.note = (r.fixKind === 'tower' || r.fixKind === 'last_cell')
        ? 'The operator reports the tower itself, ' + km + ' km from our position for this cell: our database position is probably wrong, trust the operator'
        : 'The operator\'s point is ' + km + ' km from our tower for this cell: the cell match may be wrong, trust the operator\'s point';
    } else if (out.verdict === 'off_axis') {
      out.note = 'Sector point is ' + out.bearingOffDeg + '° off the azimuth in our database';
    }
    return out;
  }

  function enrich(records, plan, results) {
    var byKey = {};
    (plan || []).forEach(function (p, i) { byKey[p.key] = resultValue((results || [])[i]); });
    return (records || []).map(function (r0) {
      var r = {};
      Object.keys(r0).forEach(function (k) { r[k] = r0[k]; });
      r.cell = r.cellQuery ? cellOf(byKey['cell:' + r.cellQuery] || { error: 'not looked up' }) : null;
      r.check = distanceCheck(r);
      r.sim = imsiHome(r.imsi);
      r.series = byKey['mc:' + r.msisdn] ? circleOf(byKey['mc:' + r.msisdn], r.msisdn) : null;
      // Where the phone is registered: the cell's own MCC-MNC first. A VLR number's series is weaker evidence --
      // Airtel's VLRs carry Mumbai / Karnataka series while the same reply's cell is an Airtel Kerala (404-95) cell
      // -- so it is used only when there is no cell (absent / failed replies).
      var cellHome = r.cellQuery ? imsiHome(r.cellQuery) : null;
      var vlrHome = byKey['mc:' + r.vlr] ? circleOf(byKey['mc:' + r.vlr], r.vlr) : null;
      r.serving = cellHome ? { circle: cellHome.circle, operator: cellHome.operator, via: 'cell' }
        : (vlrHome ? { circle: vlrHome.circle, operator: vlrHome.operator, via: 'vlr' } : null);
      r.device = r.tac && byKey['tac:' + r.tac] ? deviceOf(byKey['tac:' + r.tac]) : null;

      var flags = [];
      if (r.sim && r.serving && circleKey(r.sim.circle) !== circleKey(r.serving.circle))
        flags.push({ code: 'ROAMING', tone: 'warn', text: 'Roaming: ' + r.sim.circle + ' SIM registered in ' + r.serving.circle +
          (r.serving.via === 'vlr' ? ' (from the VLR number; no cell in the reply)' : '') });
      if (r.sim && r.series && opKey(r.sim.operator) !== opKey(r.series.operator)) {
        var merged = MERGED_INTO[opKey(r.series.operator)] === opKey(r.sim.operator);
        flags.push(merged
          ? { code: 'MERGED', tone: 'info', text: 'Number issued by ' + r.series.operator + ', now ' + r.sim.operator + ' (operator merger, not a port)' }
          : { code: 'PORTED', tone: 'info', text: 'Ported: number issued by ' + r.series.operator + ', SIM now ' + r.sim.operator });
      }
      else if (r.sim && r.series && circleKey(r.sim.circle) !== circleKey(r.series.circle))
        flags.push({ code: 'SERIES_CIRCLE', tone: 'info', text: 'Number series is ' + r.series.circle + ', SIM is ' + r.sim.circle });
      if (r.check.verdict === 'far' || r.check.verdict === 'off_axis')
        flags.push({ code: r.check.verdict === 'far' ? 'FAR_FROM_TOWER' : 'OFF_AXIS', tone: 'warn', text: r.check.note });
      if (r.coordIssue) flags.push({ code: 'BAD_COORDS', tone: 'warn', text: r.coordIssue });
      r.flags = flags;
      return r;
    });
  }

  // ------------------------------------------------------------ report model
  //
  // buildModel(enriched, caseRef) -> the console's report model (see Report.html), so the screen view,
  // share text and PDF come from the same renderers as every other search and end with the disclaimer.

  var FIX_LABEL = { handset: 'Handset fix', sector: 'Sector point', tower: 'Tower position', cell: 'Cell-based point',
    estimate: 'Network estimate', last_cell: 'Last cell (switched off)' };
  var STATUS_TAG = { located: { text: 'located', tone: 'good' }, last_known: { text: 'last known', tone: 'warn' },
    not_located: { text: 'not located', tone: 'muted' } };
  var FLAG_TONE = { ROAMING: 'warn', PORTED: 'info', MERGED: 'muted', SERIES_CIRCLE: 'muted' };
  var FLAG_TAG = { ROAMING: 'roaming', PORTED: 'ported', MERGED: 'operator merger', SERIES_CIRCLE: 'other-circle series' };
  // map colours: the operator's points by kind, our towers blue
  var POINT_COLOR = { handset: '#22c55e', estimate: '#22c55e', sector: '#ff9800', cell: '#ff9800', tower: '#e53935', last_cell: '#9e9e9e' };

  function cellTag(t) { return t ? { tag: true, text: t.text, tone: t.tone } : ''; }   // table cells need tag:true
  function pos(r) { return r.lat == null ? '' : r.lat.toFixed(5) + ', ' + r.lng.toFixed(5); }
  function both(c, o) { return [c, o].filter(Boolean).join(' · '); }
  function opName(o) { return { AIRTEL: 'Airtel', VI: 'Vi', BSNL: 'BSNL', JIO: 'Jio' }[o] || o; }
  function short(s, n) { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; }

  function checkCell(r) {
    var c = r.check || {};
    if (c.verdict === 'ok') return { tag: true, text: c.km + ' km ✓', tone: 'good' };
    if (c.verdict === 'far') return { tag: true, text: c.km + ' km — far', tone: 'bad' };
    if (c.verdict === 'off_axis') return { tag: true, text: c.bearingOffDeg + '° off axis', tone: 'warn' };
    return '';
  }
  function towerText(r) {
    if (!r.cell) return '';
    if (!r.cell.found) return r.cell.error ? 'lookup failed' : 'not in database';
    var t = r.cell.matchType === 'lac_area' ? 'LAC area (~' + (r.cell.areaRadiusKm || '?') + ' km)' : short(r.cell.address, 60);
    if (r.cell.azimuth !== null && r.cell.matchType !== 'lac_area') t += ' · ' + r.cell.azimuth + '°';
    if (r.cell.matchType === 'lac_missing') t += ' · LAC not in reply';
    return t;
  }
  function remarkText(r) {
    return [r.remarks, r.subscriberState, r.switchedOffAt ? 'switched off ' + showTime(r.switchedOffAt) : '',
      r.ageMin ? 'fix ' + r.ageMin + ' min old' : '', r.phoneState && r.phoneState !== 'ON' ? 'phone ' + r.phoneState : ''].filter(Boolean).join(' · ');
  }
  function byTime(a, b) { return (a.time || '9999') < (b.time || '9999') ? -1 : (a.time || '9999') > (b.time || '9999') ? 1 : 0; }

  function mapBlock(list) {
    var pts = list.filter(function (r) { return r.lat != null; });
    if (!pts.length) return null;
    var last = pts[pts.length - 1];
    var points = [];
    pts.forEach(function (r, i) {
      if (r !== last) points.push({ lat: r.lat, lng: r.lng, az: null, color: POINT_COLOR[r.fixKind] || '#ff9800',
        label: (i + 1) + '. ' + showTime(r.time) + ' · ' + (FIX_LABEL[r.fixKind] || 'Point') });
    });
    var towers = {};
    list.forEach(function (r) {
      var c = r.cell;
      if (!c || !c.found || c.matchType === 'lac_area' || towers[c.lat + ',' + c.lng + ',' + c.azimuth]) return;
      towers[c.lat + ',' + c.lng + ',' + c.azimuth] = 1;
      points.push({ lat: c.lat, lng: c.lng, az: c.azimuth, color: '#1565c0', label: 'Our tower · ' + r.cellQuery + (c.address ? ' · ' + short(c.address, 80) : '') });
    });
    var radiusM = last.accuracyM ? Math.min(2000, Math.max(50, last.accuracyM)) : Math.round((EXPECT_KM[last.fixKind] || 1) * 200);
    var label = 'Latest: ' + showTime(last.time) + ' · ' + (FIX_LABEL[last.fixKind] || 'Point');
    return { type: 'map', lat: last.lat, lng: last.lng, az: null, radiusM: Math.max(100, Math.min(2000, radiusM)), area: false,
      label: label, points: points, fitAll: true, color: POINT_COLOR[last.fixKind] || '#ff9800',
      link: 'https://maps.google.com/maps?q=' + last.lat.toFixed(6) + ',' + last.lng.toFixed(6), linkText: 'Open latest point in Google Maps ↗' };
  }

  function buildModel(enriched, caseRef) {
    var recs = (enriched || []).slice();
    var order = [], groups = {};
    recs.forEach(function (r) {
      if (!groups[r.msisdn]) { groups[r.msisdn] = []; order.push(r.msisdn); }
      groups[r.msisdn].push(r);
    });
    order.forEach(function (n) { groups[n].sort(byTime); });
    var count = function (f) { var m = {}; recs.forEach(function (r) { var k = f(r); m[k] = (m[k] || 0) + 1; }); return m; };
    var st = count(function (r) { return r.status; }), ops = count(function (r) { return opName(r.operator); });

    var blocks = [{ type: 'heading', text: 'LBS replies — summary', tags: [{ text: recs.length + ' replies', tone: 'muted' }, { text: order.length + ' numbers', tone: 'muted' }] }];
    blocks.push({ type: 'kv', title: 'Overview', rows: [
      ['Operators', Object.keys(ops).map(function (k) { return k + ' ' + ops[k]; }).join(', ')],
      ['Located', String(st.located || 0)], ['Last known only', String(st.last_known || 0)], ['Not located', String(st.not_located || 0)],
      ['Times', 'dd-mm-yyyy, 24-hour, as sent by the operator']] });
    blocks.push({ type: 'table', title: 'Numbers (latest reply each)', head: ['Number', 'Operator', 'Latest', 'Status', 'Position', 'Flags'],
      rows: order.map(function (n) {
        var g = groups[n], last = g[g.length - 1], codes = {};
        g.forEach(function (r) { r.flags.forEach(function (f) { if (FLAG_TAG[f.code]) codes[FLAG_TAG[f.code]] = 1; }); });
        return [n, opName(last.operator), showTime(last.time), cellTag(STATUS_TAG[last.status]), pos(last), Object.keys(codes).join(', ')];
      }) });

    order.forEach(function (n) {
      var g = groups[n], last = g[g.length - 1];
      var info = g.filter(function (r) { return r.sim; })[0] || last;
      var seenFlag = {}, tags = [], notes = [];
      g.forEach(function (r) {
        r.flags.forEach(function (f) {
          if (seenFlag[f.code + f.text]) return;
          seenFlag[f.code + f.text] = 1;
          if (FLAG_TAG[f.code]) tags.push({ text: FLAG_TAG[f.code], tone: FLAG_TONE[f.code] });
          if (f.code === 'ROAMING' || f.code === 'PORTED' || f.code === 'MERGED' || f.code === 'SERIES_CIRCLE') notes.push({ type: 'note', tone: f.code === 'ROAMING' ? 'warn' : 'info', text: f.text });
          else notes.push({ type: 'note', tone: 'warn', text: showTime(r.time) + ' · ' + (r.cellQuery || 'reply') + ': ' + f.text });
        });
      });
      var dev = g.filter(function (r) { return r.device; })[0];
      var imeis = g.map(function (r) { return r.imei; }).filter(function (x, i, a) { return x && a.indexOf(x) === i; });
      blocks.push({ type: 'heading', text: n + ' · ' + opName(last.operator), tags: [STATUS_TAG[last.status]].concat(tags) });
      blocks.push({ type: 'kv', title: 'Subscriber', rows: [
        ['SIM home (IMSI)', info.sim ? both(info.sim.circle, info.sim.operator) : ''],
        ['Number series', info.series ? both(info.series.circle, info.series.operator) : ''],
        ['Registered in', last.serving ? both(last.serving.circle, last.serving.operator) + (last.serving.via === 'vlr' ? ' (from the VLR number)' : '') : ''],
        ['Device', dev ? [dev.device.brand, dev.device.manufacturer && dev.device.manufacturer !== dev.device.brand ? '(' + dev.device.manufacturer + ')' : '', dev.device.deviceType].filter(Boolean).join(' ') : ''],
        ['IMEI', imeis.join(', ') + (imeis.length > 1 ? '  — more than one handset' : '')],
        ['IMSI', g.map(function (r) { return r.imsi; }).filter(function (x, i, a) { return x && a.indexOf(x) === i; }).join(', ')],
        ['Replies', g.length + (g.length > 1 && g[0].time ? ', ' + showTime(g[0].time) + ' to ' + showTime(last.time) : '')]] });
      blocks = blocks.concat(notes);
      blocks.push({ type: 'table', title: 'Timeline', head: ['#', 'Time', 'Status', 'Point', 'Position', 'Accuracy', 'Cell', 'Our tower', 'Check', 'Remarks'],
        rows: g.map(function (r, i) {
          return [String(i + 1), showTime(r.time) || r.timeRaw, cellTag(STATUS_TAG[r.status]), FIX_LABEL[r.fixKind] ? FIX_LABEL[r.fixKind] + (r.lbsType ? ' (' + r.lbsType + ')' : '') : (r.lbsType || ''),
            pos(r), r.accuracyM != null ? '±' + Math.round(r.accuracyM) + ' m' : '', r.cellQuery, towerText(r), checkCell(r), remarkText(r)];
        }) });
      var m = mapBlock(g);
      if (m) blocks.push(m);
    });

    var sources = ['LBS replies'];
    if (recs.some(function (r) { return r.cell; })) sources.push('Cell ID');
    if (recs.some(function (r) { return r.series || (r.serving && r.serving.via === 'vlr'); })) sources.push('Mobile Circle');
    if (recs.some(function (r) { return r.device; })) sources.push('IMEI');
    return { title: 'LBS location report', subtitle: recs.length + ' replies · ' + order.length + ' numbers',
      query: 'LBS replies (' + recs.length + ' replies, ' + order.length + ' numbers)', caseRef: caseRef || '', sources: sources, blocks: blocks };
  }

  return { parse: parse, cellQueries: cellQueries, parseTime: parseTime, showTime: showTime, split: split,
    lookupPlan: lookupPlan, enrich: enrich, buildModel: buildModel, imsiHome: imsiHome, circleKey: circleKey, opKey: opKey,
    MCC_MNC_TABLE: MCC_MNC_TABLE, MCC_MNC_ALIASES: MCC_MNC_ALIASES, EXPECT_KM: EXPECT_KM };
})();
