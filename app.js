/* Trinetra Client Console — Standalone SPA Controller */
(function () {
  'use strict';

  var IDLE_MS = 15 * 60 * 1000;
  var LBS_BATCH = 30;
  var UNAVAILABLE_NOTE = ' is not available on this server right now.';
  var CLIENT_API_LABEL = {
    SDR: 'Subscriber records',
    OSINT: 'Leak records',
    CELL_ID: 'Cell tower database',
    CRIME: 'Crime records',
    MOBILE_CIRCLE: 'Number series',
    IMEI: 'Device TAC',
    LRN: 'Porting / LRN',
    ISD: 'Country code',
    IP: 'IP & domain lookup',
    ISP: 'ISP / ASN lookup',
    DOMAIN: 'Domain WHOIS',
    OSINT_COLLECTION: 'OSINT collection',
    BANK: 'Bank / IFSC / ATM',
    BIN: 'Card BIN',
    NPCI: 'UPI / NPCI',
    SMS_HEADER: 'SMS sender ID',
    FLIGHT: 'Flight lookup',
    RAILWAY: 'Railway lookup'
  };

  var state = {
    backendUrl: '',
    user: null,
    catalog: [],
    tab: 'search',
    search: {
      q: '',
      caseRef: '',
      useCache: true,
      readings: [],
      chipOn: {},
      targets: [],
      results: null,
      at: null,
      cached: false,
      cachedAt: null,
      model: null,
      shareModel: null,
      viewMode: 'screen',
      selectedHolder: 0,
      holdersCache: {},
      osintCollected: null,
      reportId: null,
      navId: 0
    },
    lbs: {
      text: '',
      caseRef: '',
      lbsData: null,
      model: null,
      shareModel: null,
      osintCollected: null,
      reportId: null
    },
    history: {
      entries: null,
      filter: ''
    }
  };

  var idleTimer = null;

  function $(sel, root) { return (root || document).querySelector(sel); }
  function $all(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }
  function esc(s) { return typeof TRN !== 'undefined' && TRN.esc ? TRN.esc(s) : String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }

  var store = {
    get: function (k) { try { return sessionStorage.getItem(k); } catch (e) { return null; } },
    set: function (k, v) { try { sessionStorage.setItem(k, v); } catch (e) {} },
    del: function (k) { try { sessionStorage.removeItem(k); } catch (e) {} },
    lget: function (k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
    lset: function (k, v) { try { localStorage.setItem(k, v); } catch (e) {} },
    ldel: function (k) { try { localStorage.removeItem(k); } catch (e) {} }
  };

  function toast(msg, kind) {
    var box = $('#toasts');
    if (!box) return;
    var el = document.createElement('div');
    el.className = 'toast' + (kind ? ' ' + kind : '');
    el.textContent = String(msg || '');
    box.appendChild(el);
    setTimeout(function () { if (el.parentNode) el.parentNode.removeChild(el); }, 4200);
  }

  function busy(btn, on) {
    if (!btn) return;
    if (on) {
      if (btn.dataset.origHtml == null) btn.dataset.origHtml = btn.innerHTML;
      btn.disabled = true;
      btn.innerHTML = '<span class="spinner"></span>';
    } else {
      btn.disabled = false;
      if (btn.dataset.origHtml != null) {
        btn.innerHTML = btn.dataset.origHtml;
        delete btn.dataset.origHtml;
      }
    }
  }

  // Board time cell: the clock time at display size, the date small beneath it.
  function boardTime(iso) {
    var d = iso ? new Date(iso) : null;
    if (!d || isNaN(d)) return '<td class="t">' + esc(iso || '') + '</td>';
    return '<td class="t">' + esc(d.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: false })) +
      '<div class="tiny muted" style="font-family:var(--font);font-weight:400;margin-top:4px">' +
      esc(d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short' })) + '</div></td>';
  }

  function fmtTime(iso) {
    if (!iso) return '';
    var d = new Date(iso);
    if (isNaN(d)) return String(iso);
    return d.toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });
  }

  function alertBox(id) { return '<div id="' + id + '" class="alert hidden" role="alert"></div>'; }
  function showAlert(el, kind, msg) {
    if (!el) return;
    if (!msg) { el.className = 'alert hidden'; el.textContent = ''; return; }
    el.className = 'alert alert-' + kind;
    el.textContent = msg;
  }

  function digitsOnly(inp) {
    if (!inp) return;
    inp.addEventListener('input', function () { inp.value = inp.value.replace(/\D/g, ''); });
  }

  function modal(title, bodyHtml, actions) {
    closeModal();
    var root = $('#modal-root');
    var bd = document.createElement('div');
    bd.className = 'modal-backdrop';
    bd.innerHTML =
      '<div class="card modal">' +
        '<div class="row" style="margin-bottom:12px"><h2 style="margin:0">' + esc(title) + '</h2><span class="spacer"></span>' +
          '<button class="btn btn-sm btn-ghost" type="button" id="m-close" aria-label="Close">✕</button></div>' +
        '<div id="m-body">' + bodyHtml + '</div>' +
        (actions && actions.length ? '<div class="modal-actions" id="m-acts"></div>' : '') +
      '</div>';
    root.appendChild(bd);
    $('#m-close', bd).addEventListener('click', closeModal);
    bd.addEventListener('click', function (e) { if (e.target === bd) closeModal(); });
    if (actions && actions.length) {
      var bar = $('#m-acts', bd);
      actions.forEach(function (a) {
        var b = document.createElement('button');
        b.type = 'button';
        b.className = 'btn ' + (a.cls || '');
        b.textContent = a.label;
        b.addEventListener('click', function () { a.onClick && a.onClick(bd); });
        bar.appendChild(b);
      });
    }
    return bd;
  }
  function closeModal() {
    var root = $('#modal-root');
    if (root) root.innerHTML = '';
  }

  // ---- Backend URL resolution
  // Order: the address in ./config.json (published with the page; the Tailscale Funnel address is fixed),
  // then an address the officer saved by hand, then the page's own origin when the server PC serves it.
  // A saved address that no longer answers is dropped once another one works.
  // There is deliberately no ?backend= link parameter: a link could otherwise point officers at a look-alike
  // server that collects their sign-in codes. Hand-entered addresses must be a Tailscale (*.ts.net) or
  // local address for the same reason.
  function normalizeBackendUrl(raw, strict) {
    var s = String(raw || '').trim().replace(/\/+$/, '');
    if (!s) return '';
    try {
      var u = new URL(s);
      var local = u.protocol === 'http:' && (u.hostname === '127.0.0.1' || u.hostname === 'localhost');
      if (local) return u.origin;
      if (u.protocol !== 'https:') return '';
      if (strict && !/\.ts\.net$/i.test(u.hostname)) return '';
      return u.origin;
    } catch (e) {}
    return '';
  }

  async function tryPing(base) {
    try {
      var ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
      var timer = ctl ? setTimeout(function () { ctl.abort(); }, 8000) : null;
      var resp = await fetch((base || '') + '/api/client/rpc', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'ping' }),
        credentials: 'omit',
        cache: 'no-store',
        signal: ctl ? ctl.signal : undefined
      });
      if (timer) clearTimeout(timer);
      if (!resp.ok) return false;
      var j = await resp.json();
      return !!(j && j.success);
    } catch (e) {
      return false;
    }
  }

  async function resolveBackend() {
    var cfg = {};
    try {
      var r = await fetch('./config.json?_=' + Date.now(), { cache: 'no-store' });
      if (r.ok) cfg = await r.json();
    } catch (e) {}
    var configured = normalizeBackendUrl(cfg.backendUrl, false);
    var saved = normalizeBackendUrl(store.lget('trn_client_backend'), true);
    var isGithubHost = /github\.io$/i.test(window.location.hostname);

    var candidates = [];
    function add(u) { if (candidates.indexOf(u) === -1) candidates.push(u); }
    if (configured) add(configured);
    if (saved) add(saved);
    if (!isGithubHost) add(''); // same origin: the page is served by the server PC
    for (var i = 0; i < candidates.length; i++) {
      if (await tryPing(candidates[i])) {
        state.backendUrl = candidates[i];
        if (saved && candidates[i] !== saved) store.ldel('trn_client_backend');
        updateBackendBadge();
        return true;
      }
    }
    state.backendUrl = configured || saved || '';
    updateBackendBadge();
    return false;
  }

  function updateBackendBadge() {
    var badge = $('#backend-badge');
    if (!badge) return;
    if (state.backendUrl) {
      try {
        badge.textContent = new URL(state.backendUrl).host;
        badge.classList.remove('hidden');
      } catch (e) {}
    } else {
      badge.textContent = 'local';
      badge.classList.remove('hidden');
    }
  }

  function showServerConfigModal() {
    var bd = modal('Server Connection',
      '<p class="small muted">Normally not needed: the page finds the server by itself. Only if your administrator gives you a different server address (it ends in <code>.ts.net</code>), enter it here. Never enter an address received in an unexpected message.</p>' +
      '<div class="field"><label for="cfg-backend">Backend URL</label><input type="text" id="cfg-backend" placeholder="https://server-name.tailnet-name.ts.net" value="' + esc(state.backendUrl) + '"></div>' +
      alertBox('cfg-err'),
      [
        { label: 'Reset to default', onClick: function () { store.ldel('trn_client_backend'); closeModal(); location.reload(); } },
        { label: 'Save & Reconnect', cls: 'btn-primary', onClick: function (d) {
          var v = normalizeBackendUrl($('#cfg-backend', d).value, true);
          if ($('#cfg-backend', d).value.trim() && !v) {
            return showAlert($('#cfg-err', d), 'danger', 'Must be an https://….ts.net address (or http://127.0.0.1 on the server PC).');
          }
          if (v) store.lset('trn_client_backend', v); else store.ldel('trn_client_backend');
          closeModal();
          location.reload();
        } }
      ]
    );
    return bd;
  }

  function call(action, params, opts) {
    opts = opts || {};
    var payload = Object.assign({ action: action, sessionToken: store.get('trn_c_tok') || '' }, params || {});
    var base = state.backendUrl || '';
    return fetch(base + '/api/client/rpc', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      credentials: 'omit',
      cache: 'no-store'
    }).then(function (resp) {
      if (resp.status === 429) throw new Error('Too many requests from your network. Wait a minute and try again.');
      if (!resp.ok) throw new Error('Server HTTP ' + resp.status);
      return resp.json();
    }).then(function (env) {
      if (!env || !env.success) {
        var err = env && env.error || { code: 'ERROR', status: 500, message: 'Request failed.' };
        if (err.code === 'UNAUTHORIZED' && !opts.keepSession) {
          sessionLost(err.message);
        }
        var e = new Error(err.message || 'Request failed');
        e.code = err.code;
        e.status = err.status;
        throw e;
      }
      bumpIdle();
      return env.data;
    });
  }

  function fail(e) { toast(e && e.message || String(e), 'error'); }

  function bumpIdle() {
    clearTimeout(idleTimer);
    if (!state.user) return;
    idleTimer = setTimeout(function () {
      store.del('trn_c_tok');
      sessionLost('Signed out after 15 minutes of inactivity.');
    }, IDLE_MS);
  }

  function sessionLost(msg) {
    if (typeof TRN_CUSTOM !== 'undefined') TRN_CUSTOM.reset();
    state.user = null;
    clearTimeout(idleTimer);
    store.del('trn_c_tok');
    $('#app').classList.add('hidden');
    showLogin(msg || 'Session ended. Please sign in again.', 'warning');
  }

  // ---- UI Auth Screens
  function authView(sub, html, wide) {
    $('#app').classList.add('hidden');
    $('#auth-view').classList.remove('hidden');
    $('#auth-sub').textContent = sub || 'CLIENT CONSOLE';
    var card = $('#auth-card');
    card.classList.toggle('wide', !!wide);
    var cfgBtn = $('#server-cfg-btn');
    if (cfgBtn) cfgBtn.classList.remove('hidden');
    $('#auth-body').innerHTML = html;
  }

  function showLogin(info, infoKind) {
    var savedEmail = store.lget('trn_c_email') || '';
    authView('CLIENT · SIGN IN',
      (info ? '<div class="alert alert-' + (infoKind || 'info') + '">' + esc(info) + '</div>' : '') +
      '<form id="c-login-form" autocomplete="off">' +
        '<div class="field"><label for="c-email">Official Email</label>' +
          '<input id="c-email" type="email" value="' + esc(savedEmail) + '" placeholder="officer@police.gov.in" required></div>' +
        '<div class="field"><label for="c-code">6-Digit Authenticator Code</label>' +
          '<input id="c-code" type="text" class="otp-input" inputmode="numeric" autocomplete="one-time-code" maxlength="6" pattern="\\d{6}" required></div>' +
        alertBox('c-login-err') +
        '<button class="btn btn-primary" type="submit" id="c-login-btn" style="width:100%">Sign In</button>' +
      '</form>' +
      '<div class="auth-foot">' +
        '<button class="linkish" type="button" id="go-reg">Register new account</button>' +
        '<button class="linkish" type="button" id="go-resend">Resend verification email</button>' +
      '</div>',
      false
    );
    var codeInp = $('#c-code');
    digitsOnly(codeInp);
    $('#go-reg').addEventListener('click', showRegister);
    $('#go-resend').addEventListener('click', function () { showResend($('#c-email').value.trim()); });
    $('#c-login-form').addEventListener('submit', function (ev) {
      ev.preventDefault();
      var em = $('#c-email').value.trim();
      var code = $('#c-code').value.trim();
      var btn = $('#c-login-btn');
      showAlert($('#c-login-err'), 'danger', '');
      busy(btn, true);
      call('login', { email: em, code: code }, { keepSession: true }).then(function (data) {
        busy(btn, false);
        store.set('trn_c_tok', data.sessionToken);
        store.lset('trn_c_email', em);
        state.user = data.user;
        enterApp();
      }, function (e) {
        busy(btn, false);
        showAlert($('#c-login-err'), 'danger', e.message || String(e));
      });
    });
  }

  function showResend(prefillEmail) {
    authView('RESEND VERIFICATION',
      '<p class="small muted">Enter the email address used during registration to receive a new verification link.</p>' +
      '<form id="rs-form">' +
        '<div class="field"><label for="rs-email">Official Email</label>' +
          '<input id="rs-email" type="email" value="' + esc(prefillEmail || '') + '" required></div>' +
        alertBox('rs-err') +
        '<button class="btn btn-primary" type="submit" id="rs-btn" style="width:100%">Send verification link</button>' +
      '</form>' +
      '<div class="auth-foot"><button class="linkish" type="button" id="rs-back">Back to sign in</button></div>',
      false
    );
    $('#rs-back').addEventListener('click', function () { showLogin(); });
    $('#rs-form').addEventListener('submit', function (ev) {
      ev.preventDefault();
      var em = $('#rs-email').value.trim();
      var btn = $('#rs-btn');
      busy(btn, true);
      call('resend', { email: em }, { keepSession: true }).then(function () {
        busy(btn, false);
        showEmailSent(em, 'A new verification link has been sent.');
      }, function (e) {
        busy(btn, false);
        showAlert($('#rs-err'), 'danger', e.message || String(e));
      });
    });
  }

  function shrinkPhoto(file) {
    return new Promise(function (resolve, reject) {
      if (!file || !file.type || !/^image\//i.test(file.type)) {
        return reject(new Error('Please select a valid JPEG, PNG or WebP image.'));
      }
      var reader = new FileReader();
      reader.onerror = function () { reject(new Error('Could not read selected file.')); };
      reader.onload = function () {
        var img = new Image();
        img.onerror = function () { reject(new Error('Unsupported image format.')); };
        img.onload = function () {
          var maxDim = 1280;
          var w = img.naturalWidth || img.width;
          var h = img.naturalHeight || img.height;
          if (w > maxDim || h > maxDim) {
            var s = maxDim / Math.max(w, h);
            w = Math.round(w * s);
            h = Math.round(h * s);
          }
          var canvas = document.createElement('canvas');
          canvas.width = w;
          canvas.height = h;
          canvas.getContext('2d').drawImage(img, 0, 0, w, h);
          var dataUrl = canvas.toDataURL('image/jpeg', 0.84);
          if (dataUrl.length > 2650000) {
            dataUrl = canvas.toDataURL('image/jpeg', 0.65);
          }
          resolve(dataUrl);
        };
        img.src = reader.result;
      };
      reader.readAsDataURL(file);
    });
  }

  function showRegister() {
    var imgs = { front: '', back: '' };
    authView('OFFICER REGISTRATION',
      '<p class="small muted">All fields and both sides of your official Department ID card are required for administrator approval.</p>' +
      '<form id="reg-form" autocomplete="off">' +
        '<div class="grid-2">' +
          '<div class="field"><label for="r-name">Full Name</label><input id="r-name" type="text" required></div>' +
          '<div class="field"><label for="r-desig">Designation / Rank</label><input id="r-desig" type="text" placeholder="e.g. SI / Inspector" required></div>' +
          '<div class="field"><label for="r-station">Police Station / Unit</label><input id="r-station" type="text" required></div>' +
          '<div class="field"><label for="r-dist">District / City</label><input id="r-dist" type="text" required></div>' +
          '<div class="field"><label for="r-phone">Official Mobile</label><input id="r-phone" type="text" inputmode="numeric" placeholder="10-digit mobile" required></div>' +
          '<div class="field"><label for="r-dept">Department / PEN / Badge ID</label><input id="r-dept" type="text" required></div>' +
        '</div>' +
        '<div class="field"><label for="r-email">Official Email</label><input id="r-email" type="email" required></div>' +
        '<div class="grid-2" style="margin-bottom:12px">' +
          '<label class="id-pick" id="pick-front"><input type="file" accept="image/*" id="f-front"><span class="small">Upload ID Card Front</span></label>' +
          '<label class="id-pick" id="pick-back"><input type="file" accept="image/*" id="f-back"><span class="small">Upload ID Card Back</span></label>' +
        '</div>' +
        '<label class="check"><input type="checkbox" id="r-agree" required><span>I certify I am an authorized officer / LEA personnel using Trinetra solely for lawful official investigation and understand all queries and exports are permanently audited.</span></label>' +
        alertBox('reg-err') +
        '<button class="btn btn-primary" type="submit" id="reg-btn" style="width:100%">Submit Registration</button>' +
      '</form>' +
      '<div class="auth-foot"><button class="linkish" type="button" id="reg-back">Back to sign in</button></div>',
      true
    );

    function wirePick(inputSel, boxSel, side) {
      $(inputSel).addEventListener('change', function (e) {
        var f = e.target.files && e.target.files[0];
        if (!f) return;
        shrinkPhoto(f).then(function (dataUrl) {
          imgs[side] = dataUrl;
          var box = $(boxSel);
          box.classList.add('has');
          var oldImg = $('img', box);
          if (oldImg) oldImg.remove();
          var im = document.createElement('img');
          im.src = dataUrl;
          box.insertBefore(im, box.querySelector('span'));
          box.querySelector('span').textContent = side.toUpperCase() + ' READY (tap to replace)';
        }, function (err) {
          toast(err.message, 'error');
        });
      });
    }
    wirePick('#f-front', '#pick-front', 'front');
    wirePick('#f-back', '#pick-back', 'back');
    $('#reg-back').addEventListener('click', function () { showLogin(); });

    $('#reg-form').addEventListener('submit', function (ev) {
      ev.preventDefault();
      if (!imgs.front || !imgs.back) {
        return showAlert($('#reg-err'), 'danger', 'Please attach both front and back images of your official ID card.');
      }
      var btn = $('#reg-btn');
      busy(btn, true);
      showAlert($('#reg-err'), 'danger', '');
      call('register', {
        name: $('#r-name').value.trim(),
        designation: $('#r-desig').value.trim(),
        station: $('#r-station').value.trim(),
        district: $('#r-dist').value.trim(),
        phone: $('#r-phone').value.trim(),
        deptId: $('#r-dept').value.trim(),
        email: $('#r-email').value.trim(),
        frontImage: imgs.front,
        backImage: imgs.back
      }, { keepSession: true }).then(function (res) {
        busy(btn, false);
        showEmailSent($('#r-email').value.trim(), res.message || '', res.clientCode, res.emailSent === false);
      }, function (e) {
        busy(btn, false);
        showAlert($('#reg-err'), 'danger', e.message || String(e));
      });
    });
  }

  function showEmailSent(email, msg, clientCode, noSmtp) {
    authView('VERIFICATION PENDING',
      '<div style="text-align:center"><div class="done-icon">✓</div><h1>Check your email</h1></div>' +
      '<p class="small">' + esc(msg || ('Verification instructions were sent to ' + email)) + '</p>' +
      (clientCode ? '<p class="small muted">Client Code: <code class="mono">' + esc(clientCode) + '</code></p>' : '') +
      (noSmtp ? '<div class="alert alert-warning">Server SMTP is not configured yet. Ask your Administrator to generate your verification link from the Admin Console → Users tab.</div>' : '') +
      '<div class="auth-foot"><button class="linkish" type="button" id="es-login">Back to sign in</button></div>',
      false
    );
    $('#es-login').addEventListener('click', function () { showLogin(); });
  }

  function runVerify(token) {
    authView('VERIFYING EMAIL', '<p class="muted"><span class="spinner"></span> Validating verification link…</p>', false);
    call('verify_email', { token: token }, { keepSession: true }).then(function (res) {
      try {
        var url = new URL(window.location.href);
        url.searchParams.delete('verify');
        window.history.replaceState({}, '', url.pathname + url.search);
      } catch (e) {}
      showEnroll(res);
    }, function (e) {
      authView('VERIFICATION FAILED',
        '<div class="alert alert-danger">' + esc(e.message || String(e)) + '</div>' +
        '<div class="auth-foot"><button class="linkish" type="button" id="vf-back">Go to sign in</button></div>',
        false
      );
      $('#vf-back').addEventListener('click', function () { showLogin(); });
    });
  }

  function showEnroll(r) {
    authView('AUTHENTICATOR SETUP',
      '<p class="small">Welcome <b>' + esc(r.name) + '</b> (<code class="mono">' + esc(r.clientCode) + '</code>). Scan this QR code in Google Authenticator, Microsoft Authenticator or Authy.</p>' +
      '<div class="qr-wrap"><div class="qr-box" id="qr"></div></div>' +
      '<div class="field"><label>Or enter setup key manually</label><div class="secret">' + esc(r.secret) + '</div></div>' +
      '<form id="enroll-form">' +
        '<div class="field"><label for="enroll-code">Enter 6-digit code to bind</label>' +
          '<input id="enroll-code" type="text" class="otp-input" inputmode="numeric" autocomplete="one-time-code" maxlength="6" pattern="\\d{6}" required></div>' +
        alertBox('enroll-err') +
        '<button class="btn btn-primary" type="submit" id="enroll-btn" style="width:100%">Verify &amp; Request Approval</button>' +
      '</form>',
      false
    );
    $('#qr').innerHTML = QR.toSvg(r.otpauthUri, 220);
    digitsOnly($('#enroll-code'));
    $('#enroll-form').addEventListener('submit', function (ev) {
      ev.preventDefault();
      var btn = $('#enroll-btn');
      busy(btn, true);
      showAlert($('#enroll-err'), 'danger', '');
      call('enroll_confirm', { email: r.email, code: $('#enroll-code').value.trim() }, { keepSession: true }).then(function () {
        busy(btn, false);
        authView('AWAITING APPROVAL',
          '<div style="text-align:center"><div class="done-icon">✓</div><h1>Authenticator linked</h1></div>' +
          '<p class="small muted">Your email and authenticator are now verified. Your administrator will review your ID card and approve access shortly.</p>' +
          '<div class="auth-foot"><button class="linkish" type="button" id="ap-login">Sign in</button></div>',
          false
        );
        $('#ap-login').addEventListener('click', function () { showLogin(); });
      }, function (e) {
        busy(btn, false);
        showAlert($('#enroll-err'), 'danger', e.message || String(e));
      });
    });
  }

  // ---- Signed-In App Shell
  function enterApp() {
    $('#auth-view').classList.add('hidden');
    $('#app').classList.remove('hidden');
    $('#who-name').textContent = state.user.name || state.user.email;
    $('#who-id').textContent = [state.user.designation, state.user.clientCode].filter(Boolean).join(' · ');
    updateBackendBadge();
    bumpIdle();
    call('catalog', {}).then(function (cat) {
      state.catalog = Array.isArray(cat) ? cat : [];
      render();
    }, function (e) {
      fail(e);
      render();
    });
  }

  function byId(id) {
    return state.catalog.filter(function (e) { return e.id === id; })[0];
  }
  function apiLabel(e) { return e ? (CLIENT_API_LABEL[e.id] || e.name) : 'This search'; }
  function apiListed(e) { return e && e.id !== 'OSINT'; }
  function lookupLabel(e, l) {
    return e && e.id === 'SDR' && /all fields/i.test(l.label || '') ? 'Mobile number / person / address' : (l && l.label || '');
  }

  function finishModel(model) {
    if (!model) return model;
    if (state.user) {
      model.generatedBy = [state.user.name, state.user.designation, state.user.station].filter(Boolean).join(', ') +
        (state.user.clientCode ? ' · ' + state.user.clientCode : '');
    }
    return model;
  }

  // Page title at specimen scale: the section name, then a thin line saying what it is for.
  var PAGE_TITLES = {
    search: ['Search', 'every record'],
    lbs: ['LBS', 'location replies'],
    cases: ['Cases', 'accused & CDRs'],
    tools: ['Tools', 'workbench'],
    datasets: ['Datasets', 'published to you'],
    history: ['History', 'last 30 days']
  };
  function setPageTitle(tab) {
    var h = $('#page-title');
    if (!h) return;
    var t = PAGE_TITLES[tab] || [tab, ''];
    h.innerHTML = esc(t[0]) + (t[1] ? ' <span class="thin">' + esc(t[1]) + '</span>' : '');
    document.title = t[0] + ' · Trinetra Client Console';
  }

  function render() {
    $all('.tab').forEach(function (t) {
      t.setAttribute('aria-selected', String(t.dataset.tab === state.tab));
    });
    setPageTitle(state.tab);
    var main = $('#main');
    if (state.tab === 'search') renderSearch(main);
    else if (state.tab === 'lbs') renderLbs(main);
    else if (state.tab === 'cases' && typeof TRN_CASES !== 'undefined') TRN_CASES.render(main);
    else if (state.tab === 'tools' && typeof TRN_TOOLS !== 'undefined') TRN_TOOLS.render(main);
    else if (state.tab === 'datasets' && typeof TRN_CUSTOM !== 'undefined') {
      TRN_CUSTOM.render(main, {
        call: call, esc: esc, toast: toast, busy: busy,
        caseRef: function () { return state.search.caseRef || ''; },
        setCaseRef: function (v) { state.search.caseRef = v; }
      });
    }
    else renderHistory(main);
  }

  // ---- Search Tab
  function renderSearch(main) {
    var s = state.search;
    main.innerHTML =
      '<div class="card">' +
        '<div class="search-box">' +
          '<input id="q" type="search" aria-label="Identifier to look up" placeholder="Number, IMEI, IP…" value="' + esc(s.q) + '" autofocus>' +
          '<button class="btn btn-primary" id="search-btn" type="button">Search</button>' +
        '</div>' +
        '<div class="chips" id="chips"></div>' +
        '<label class="label" for="case-ref" style="margin:16px 0 0">Case reference · printed on the report and the audit log</label>' +
        '<div class="case-row" style="margin-top:6px">' +
          '<input id="case-ref" type="text" placeholder="Crime No. / FIR / GD" value="' + esc(s.caseRef) + '">' +
          '<label class="row small muted" style="cursor:pointer"><input type="checkbox" id="use-cache"' + (s.useCache ? ' checked' : '') + ' style="width:auto;height:auto;accent-color:var(--mint)"> Use 30-day cached result</label>' +
        '</div>' +
        '<details class="adv" id="adv-box"><summary>Subscriber advanced fields (Name · Guardian · Address · DOB · Alternate · IMEI)</summary><div id="adv-inner"></div></details>' +
      '</div>' +
      '<div class="card report hidden" id="report-card"></div>';

    var qInp = $('#q', main);
    var cInp = $('#case-ref', main);
    qInp.addEventListener('input', function () {
      s.q = qInp.value;
      updateChips();
    });
    qInp.addEventListener('keydown', function (e) { if (e.key === 'Enter') runUniversal(); });
    cInp.addEventListener('input', function () { s.caseRef = cInp.value; });
    $('#use-cache', main).addEventListener('change', function (e) { s.useCache = e.target.checked; });
    $('#search-btn', main).addEventListener('click', runUniversal);
    sdrSearchForm($('#adv-inner', main));
    updateChips();
    if (s.model) showReport(s);
  }

  function updateChips() {
    var box = $('#chips');
    if (!box) return;
    var s = state.search;
    if (!s.q.trim()) {
      s.readings = [];
      s.targets = [];
      box.innerHTML = '<span class="small muted">Type a phone, CGI, IMEI, IFSC, BIN, UPI handle, IP, domain, SMS header, train/flight, or crime case to auto-detect lookups.</span>';
      return;
    }
    var readings = TRN.detectQuery(s.q, state.catalog) || [];
    s.readings = readings;
    if (!readings.length) {
      s.targets = [];
      box.innerHTML = '<span class="small muted">No enabled lookup matched this query format.</span>';
      return;
    }
    box.innerHTML = readings.map(function (r, i) {
      var checked = r.key in s.chipOn ? s.chipOn[r.key] : !!r.on;
      var apiTxt = (r.targets || []).map(function (t) { return apiLabel(byId(t.apiId)) || t.apiId; })
        .filter(function (v, idx, a) { return v && a.indexOf(v) === idx; }).join(' · ');
      return '<label class="chip' + (checked ? ' on' : '') + '"><input type="checkbox" data-ri="' + i + '"' + (checked ? ' checked' : '') + '><span>' +
        esc(r.label) + '</span><span class="apis">' + esc(apiTxt) + '</span></label>';
    }).join('');
    $all('input[data-ri]', box).forEach(function (chk) {
      chk.addEventListener('change', function () {
        var r = readings[Number(chk.dataset.ri)];
        if (r) s.chipOn[r.key] = chk.checked;
        chk.closest('.chip').classList.toggle('on', chk.checked);
      });
    });
  }

  function sdrSearchForm(box) {
    if (!box) return;
    var e = byId('SDR');
    if (!e || !e.configured) {
      box.innerHTML = '<p class="small muted" style="margin-top:8px">Subscriber record search is not enabled on your account.</p>';
      return;
    }
    box.innerHTML =
      '<div class="adv-grid">' +
        '<div class="field"><label>Name</label><input type="text" id="sdr-name" placeholder="Name"></div>' +
        '<div class="field"><label>Guardian / Father</label><input type="text" id="sdr-guard" placeholder="Father / Husband"></div>' +
        '<div class="field"><label>Address</label><input type="text" id="sdr-addr" placeholder="Locality / Street"></div>' +
        '<div class="field"><label>Date of Birth</label><input type="text" id="sdr-dob" placeholder="DD-MM-YYYY"></div>' +
        '<div class="field"><label>Alternate / ID</label><input type="text" id="sdr-alt" placeholder="Alt no / ID"></div>' +
        '<div class="field"><label>IMEI</label><input type="text" id="sdr-imei" placeholder="14-15 digits"></div>' +
        '<div><button class="btn btn-primary" type="button" id="sdr-adv-btn" style="width:100%">Run Subscriber Search</button></div>' +
      '</div>';
    $('#sdr-adv-btn', box).addEventListener('click', function (ev) {
      var crit = {
        name: $('#sdr-name', box).value.trim(),
        guardian: $('#sdr-guard', box).value.trim(),
        address: $('#sdr-addr', box).value.trim(),
        dob: $('#sdr-dob', box).value.trim(),
        altPhone: $('#sdr-alt', box).value.trim(),
        imei: $('#sdr-imei', box).value.trim()
      };
      if (!Object.keys(crit).some(function (k) { return crit[k]; })) {
        return toast('Enter at least one subscriber field.', 'error');
      }
      var summary = Object.keys(crit).filter(function (k) { return crit[k]; }).map(function (k) { return crit[k]; }).join(' · ');
      runLookups(summary, [{ apiId: 'SDR', fn: 'adminSearchSubscribers', args: [crit], label: 'Subscriber search' }], ev.currentTarget, { history: true });
    });
  }

  function runUniversal() {
    var box = $('#chips');
    var s = state.search;
    if (!s.readings || !s.readings.length) s.readings = TRN.detectQuery(s.q, state.catalog) || [];
    var chosen = [];
    if (box) {
      $all('input[data-ri]', box).forEach(function (chk) {
        if (chk.checked) {
          var r = s.readings[Number(chk.dataset.ri)];
          if (r && r.targets) chosen = chosen.concat(r.targets);
        }
      });
    }
    if (!chosen.length) {
      (s.readings || []).filter(function (r) { return r.on; }).forEach(function (r) { chosen = chosen.concat(r.targets || []); });
    }
    s.targets = chosen;
    if (!chosen.length) return toast('Select at least one lookup interpretation above.', 'error');
    runLookups(s.q.trim(), chosen, $('#search-btn'), { history: true });
  }

  function runLookups(query, targets, btn, opts) {
    opts = opts || {};
    var s = state.search;
    var card = $('#report-card');
    card.classList.remove('hidden');
    card.innerHTML = '<p class="muted"><span class="spinner"></span> Querying local Trinetra database…</p>';
    busy(btn, true);
    call('lookup_many', {
      query: query,
      targets: targets,
      caseRef: s.caseRef,
      cache: !!s.useCache && !opts.fresh,
      fresh: !!opts.fresh,
      history: !!opts.history
    }).then(function (res) {
      busy(btn, false);
      s.results = res.results || [];
      s.at = res.at;
      s.cached = !!res.cached;
      s.cachedAt = res.cachedAt || null;
      s.selectedHolder = 0;
      s.holdersCache = {};
      s.osintCollected = null;
      s.reportId = null;
      s.navId++;
      rebuildSearchModel();
      showReport(s);
    }, function (e) {
      busy(btn, false);
      card.innerHTML = '<div class="alert alert-danger">' + esc(e.message || String(e)) + '</div>';
    });
  }

  function isHolderItem(r) {
    return r && r.apiId === 'SDR' && r.fn === 'adminTestCurrentOwner' && r.result && Array.isArray(r.result.tenure);
  }
  function holderPhone(r) { return ((r.result.tenure || [])[0] || {}).phone || ''; }

  function holderResults() {
    var s = state.search;
    if (!s.results) return [];
    var cache = s.holdersCache[s.selectedHolder];
    var cachedSdr = cache && cache.results && cache.results.filter(function (x) { return x && x.apiId === 'SDR' && x.ok; })[0];
    var cachedCrime = cache && cache.results && cache.results.filter(function (x) { return x && x.apiId === 'CRIME'; })[0];
    var out = s.results.map(function (r) {
      if (isHolderItem(r)) {
        var cp = JSON.parse(JSON.stringify(cachedSdr || r));
        cp.result = cp.result || {};
        cp.result.selectedHolder = s.selectedHolder;
        return cp;
      }
      if (cachedCrime && r && r.apiId === 'CRIME') return cachedCrime;
      return r;
    });
    if (cachedCrime && !out.some(function (x) { return x && x.apiId === 'CRIME'; })) out.push(cachedCrime);
    return out;
  }

  function rebuildSearchModel() {
    var s = state.search;
    var results = holderResults();
    var full = TRN.buildReport(s.q, results, state.catalog, s.caseRef);
    full.generatedAt = s.at;
    if (s.cached) {
      full.blocks.unshift({ type: 'note', tone: 'info', text: 'Cached result from ' + fmtTime(s.cachedAt) + ' (use Refresh live to re-query).' });
    }
    var summary = TRN.clientSummary(results, s.q, s.caseRef);
    var screen = TRN.clientScreen(summary, full);
    screen.generatedAt = s.at;
    s.model = finishModel(s.viewMode === 'full' ? TRN.clientView(full) : screen);
    var shareBase = TRN.clientShare(screen) || (s.viewMode === 'full' ? TRN.clientView(full) : screen);
    shareBase.generatedAt = s.at;
    s.shareModel = finishModel(shareBase);
  }

  function selectHolder(i) {
    var s = state.search;
    if (s.selectedHolder === i) return;
    s.selectedHolder = i;
    rebuildSearchModel();
    showReport(s);
  }

  function moreDetails(phone, holderIdx, btn) {
    var s = state.search;
    var holders = [];
    s.results.forEach(function (r) {
      if (isHolderItem(r)) holders = TRN.sdrHolders(r.result.tenure);
    });
    var picked = holders[holderIdx];
    if (!picked) return;
    var targets = [{ apiId: 'SDR', fn: 'adminTestLookup', args: [phone], label: 'Subscriber full details', holder: picked.keys || [] }];
    busy(btn, true);
    call('lookup_many', { query: phone, targets: targets, caseRef: s.caseRef }).then(function (res) {
      busy(btn, false);
      s.holdersCache[holderIdx] = { results: res.results || [] };
      rebuildSearchModel();
      showReport(s);
    }, function (e) {
      busy(btn, false);
      fail(e);
    });
  }

  function collectOsintForReport(s, ent, btn, forceRefresh) {
    var e = byId('OSINT_COLLECTION');
    if (!e || !e.configured) return toast('OSINT collection is not available.', 'error');
    busy(btn, true);
    call('lookup_many', {
      query: ent.value || s.q,
      targets: [{ apiId: 'OSINT_COLLECTION', fn: 'collectEntities', args: [ent, { refresh: !!forceRefresh }], label: 'OSINT collection' }],
      caseRef: s.caseRef
    }).then(function (res) {
      busy(btn, false);
      var item = (res.results || [])[0];
      if (!item || !item.ok) return toast((item && item.error) || 'OSINT collection failed.', 'error');
      if (s === state.search) {
        s.results = (s.results || []).filter(function (x) { return x.apiId !== 'OSINT_COLLECTION'; }).concat([item]);
        rebuildSearchModel();
      } else {
        s.osintCollected = { all: item };
        buildLbsModel(s, s.lbsData.at);
      }
      showReport(s);
    }, function (e2) {
      busy(btn, false);
      fail(e2);
    });
  }

  function initMaps(root) {
    if (typeof L === 'undefined') return;
    $all('.rp-map', root).forEach(function (el) {
      if (el.dataset.inited) return;
      el.dataset.inited = '1';
      drawCellMap(el);
    });
  }

  function drawCellMap(el) {
    var lat = parseFloat(el.dataset.lat);
    var lng = parseFloat(el.dataset.lng);
    if (!isFinite(lat) || !isFinite(lng)) return;
    var map = L.map(el).setView([lat, lng], 14);
    var dark = L.tileLayer('https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png', { attribution: '© OSM © CARTO', maxZoom: 19 }).addTo(map);
    var osm = L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { attribution: '© OpenStreetMap', maxZoom: 19 });
    L.control.layers({ Dark: dark, Street: osm }).addTo(map);

    var points = [];
    try { points = JSON.parse(el.dataset.points || '[]'); } catch (e) {}
    var bounds = [];

    if (points.length) {
      points.forEach(function (pt, idx) {
        if (!isFinite(pt.lat) || !isFinite(pt.lng)) return;
        bounds.push([pt.lat, pt.lng]);
        L.circleMarker([pt.lat, pt.lng], {
          radius: 7,
          color: pt.color || '#19ffb6',
          fillColor: pt.color || '#19ffb6',
          fillOpacity: 0.75,
          weight: 2
        }).bindPopup('<b>#' + (idx + 1) + '</b> ' + esc(pt.label || '')).addTo(map);
      });
      if (bounds.length > 1) {
        L.polyline(bounds, { color: '#3a9cff', weight: 2, dashArray: '5,5' }).addTo(map);
        map.fitBounds(bounds, { padding: [26, 26], maxZoom: 15 });
      }
    } else {
      L.marker([lat, lng]).bindPopup(esc(el.dataset.label || 'Tower')).addTo(map);
      var rad = parseFloat(el.dataset.radius) || 1200;
      var az = el.dataset.az !== '' ? parseFloat(el.dataset.az) : NaN;
      if (isFinite(az)) {
        var pts = [[lat, lng]];
        var rLat = rad / 111320;
        var rLng = rad / (111320 * Math.cos(lat * Math.PI / 180));
        for (var a = az - 35; a <= az + 35; a += 5) {
          var radA = a * Math.PI / 180;
          pts.push([lat + rLat * Math.cos(radA), lng + rLng * Math.sin(radA)]);
        }
        L.polygon(pts, { color: '#19ffb6', fillColor: '#19ffb6', fillOpacity: 0.18, weight: 1.5 }).addTo(map);
      } else {
        L.circle([lat, lng], { radius: rad, color: '#3a9cff', fillOpacity: 0.12 }).addTo(map);
      }
    }
    setTimeout(function () { map.invalidateSize(); }, 180);
  }

  // Lead segment of the boarding pass: the identifier at specimen scale, then what answered and for which case.
  function passLead(s) {
    var res = s.results || [];
    var hits = res.filter(function (r) { return r && r.ok && TRN.hasData(r.result); }).length;
    return '<div class="pass-lead"><div class="pl-q">' + esc(s.q || '') + '</div><div class="pl-meta">' +
      '<b class="' + (hits ? 'hit' : 'miss') + '">' + hits + '</b> of ' + res.length + (res.length === 1 ? ' source' : ' sources') + ' found a record' +
      (s.caseRef ? '<br>Case: ' + esc(s.caseRef) : '') + '</div></div>';
  }

  // Held rows on a board: a row marked .chg keeps its signal yellow until it is hovered, focused or opened.
  function holdRows(box, onClear) {
    $all('tr.chg', box).forEach(function (tr) {
      tr.tabIndex = 0;
      // keep the tab stop while the row has focus (removing it would drop focus to <body>); retire it on blur
      function clear() {
        tr.classList.remove('chg'); if (onClear) onClear(tr);
        if (document.activeElement === tr) tr.addEventListener('blur', function () { tr.removeAttribute('tabindex'); }, { once: true });
        else tr.removeAttribute('tabindex');
      }
      ['pointerenter', 'focusin', 'click'].forEach(function (ev) { tr.addEventListener(ev, clear, { once: true }); });
    });
  }

  function showReport(s) {
    var card = $('#report-card');
    if (!card || !s.model) return;
    card.classList.remove('hidden');
    var isSearch = s === state.search;
    card.innerHTML =
      '<div class="report-bar">' +
        '<h2 style="margin:0">Report</h2>' +
        '<span class="spacer"></span>' +
        (isSearch ? '<select id="rp-view"><option value="screen"' + (s.viewMode === 'screen' ? ' selected' : '') + '>Summary view</option><option value="full"' + (s.viewMode === 'full' ? ' selected' : '') + '>Full detail</option></select>' : '') +
        (isSearch && typeof TRN_TOOLS !== 'undefined' && /^[6-9]\d{9}$/.test((s.q || '').replace(/\D/g, '').slice(-10)) ? '<button class="btn btn-sm" id="rp-mni" type="button">360° MNI</button>' : '') +
        (isSearch ? '<button class="btn btn-sm" id="rp-refresh" type="button">Refresh live</button>' : '') +
        '<button class="btn btn-sm" id="rp-osint" type="button">OSINT probe</button>' +
        '<select id="rp-fmt"><option value="whatsapp">WhatsApp</option><option value="whatsapp_android">WhatsApp Android</option><option value="telegram">Telegram</option><option value="plain">Plain text</option></select>' +
        '<button class="btn btn-sm" id="rp-copy" type="button">Copy text</button>' +
        '<button class="btn btn-sm btn-primary" id="rp-pdf" type="button">Export PDF</button>' +
      '</div>' +
      passLead(s) +
      TRN.reportBodyHtml(s.model) +
      '<p class="small rp-disclaimer">' + esc(TRN.DISCLAIMER) + '</p>';

    if ($('#rp-view', card)) {
      $('#rp-view', card).addEventListener('change', function (e) {
        s.viewMode = e.target.value;
        rebuildSearchModel();
        showReport(s);
      });
    }
    if ($('#rp-refresh', card)) {
      $('#rp-refresh', card).addEventListener('click', function (ev) {
        runLookups(s.q.trim(), s.targets, ev.currentTarget, { fresh: true, history: true });
      });
    }
    if ($('#rp-mni', card) && typeof TRN_TOOLS !== 'undefined') {
      $('#rp-mni', card).addEventListener('click', function () {
        var ph = (s.q || '').replace(/\D/g, '').slice(-10);
        state.tab = 'tools';
        TRN_TOOLS.openTool('mni', ph);
      });
    }
    $('#rp-osint', card).addEventListener('click', function (ev) {
      var ents = TRN.extractOsintEntities(s.model);
      collectOsintForReport(s, (ents && ents.items && ents.items.length) ? ents : { query: s.model.query }, ev.currentTarget, false);
    });
    $('#rp-copy', card).addEventListener('click', function () {
      var fmt = $('#rp-fmt', card).value;
      var m = s.shareModel || s.model;
      var txt = TRN.reportToRichText(m, fmt, { reportId: s.reportId });
      copyText(txt, fmt, m);
    });
    $('#rp-pdf', card).addEventListener('click', function (ev) { exportPdf(ev.currentTarget, s); });

    $all('.rp-tl-item[data-holder]', card).forEach(function (b) {
      b.addEventListener('click', function () { selectHolder(Number(b.dataset.holder)); });
    });
    $all('button[data-more]', card).forEach(function (b) {
      b.addEventListener('click', function () {
        moreDetails(b.dataset.phone || s.q, Number(b.dataset.holder != null ? b.dataset.holder : s.selectedHolder), b);
      });
    });
    $all('button[data-pivot-phone]', card).forEach(function (b) {
      b.addEventListener('click', function () {
        state.tab = 'search';
        state.search.q = b.dataset.pivotPhone;
        state.search.chipOn = {};
        render();
        runUniversal();
      });
    });

    initMaps(card);
  }

  function copyText(txt, fmt, model) {
    call('audit_share', {
      query: model.query || '',
      sources: (model.sources || []).join(','),
      format: fmt,
      caseRef: model.caseRef || ''
    }).catch(function () {});
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(txt).then(function () {
        toast('Copied ' + fmt + ' report text.', 'success');
      }, function () { previewText(txt, true); });
    } else {
      previewText(txt, false);
    }
  }

  function previewText(t, copyFailed) {
    modal('Share report text',
      (copyFailed ? '<div class="alert alert-warning">Clipboard access blocked — select and copy below.</div>' : '') +
      '<pre class="share-preview">' + esc(t) + '</pre>',
      [{ label: 'Close', cls: 'btn-primary', onClick: closeModal }]
    );
  }

  function exportPdf(btn, s) {
    var m = s.shareModel || s.model;
    busy(btn, true);
    call('export_pdf', { model: m, caseRef: s.caseRef }).then(function (meta) {
      busy(btn, false);
      s.reportId = meta.reportId;
      m.generatedBy = meta.generatedBy || m.generatedBy;
      m.generatedAt = meta.generatedAt || m.generatedAt;
      var blob = TRN_PDF.build(m, meta, typeof TRINETRA_LOGO_DATA_URI !== 'undefined' ? TRINETRA_LOGO_DATA_URI : '');
      var url = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = url;
      a.download = meta.fileName || (meta.reportId + '.pdf');
      document.body.appendChild(a);
      a.click();
      setTimeout(function () { URL.revokeObjectURL(url); a.remove(); }, 2000);
      toast('Saved PDF ' + (meta.fileName || meta.reportId), 'success');
    }, function (e) {
      busy(btn, false);
      fail(e);
    });
  }

  // ---- LBS Tab
  function renderLbs(main) {
    var s = state.lbs;
    main.innerHTML =
      '<div class="card">' +
        '<h2>LBS replies</h2>' +
        '<p class="muted small" style="margin-top:0">Paste operator location replies as received (Airtel, Vi, BSNL, Jio). Parsed locally; cell IDs, number series and TAC codes are enriched from local PostgreSQL.</p>' +
        '<textarea id="lbs-text" rows="12" spellcheck="false" style="width:100%;font:12.5px/1.5 var(--mono)" placeholder="MOB 91…\nL. Act. 16-10-2026 08:06:26\nCGI 404-95-0-…">' + esc(s.text) + '</textarea>' +
        '<div class="small muted" id="lbs-parse" style="margin-top:8px"></div>' +
        '<div class="case-row"><input id="lbs-case" type="text" placeholder="Case / FIR / GD purpose (printed on PDF & audit log)" value="' + esc(s.caseRef) + '">' +
          '<button class="btn btn-primary" id="lbs-run" type="button">Analyse</button></div>' +
      '</div>' +
      '<div class="card report hidden" id="report-card"></div>';
    var ta = $('#lbs-text', main), timer = null;
    ta.addEventListener('input', function () {
      s.text = ta.value;
      clearTimeout(timer);
      timer = setTimeout(lbsParsePreview, 250);
    });
    $('#lbs-case', main).addEventListener('input', function (e) { s.caseRef = e.target.value; });
    $('#lbs-run', main).addEventListener('click', function (ev) { runLbs(ev.currentTarget); });
    lbsParsePreview();
    if (s.model) showReport(s);
  }

  function lbsParsePreview() {
    var el = $('#lbs-parse');
    if (!el) return;
    if (!state.lbs.text.trim()) { el.innerHTML = ''; return; }
    var p = LBS.parse(state.lbs.text), ops = {}, nums = {};
    p.records.forEach(function (r) { ops[r.operator] = (ops[r.operator] || 0) + 1; nums[r.msisdn] = 1; });
    el.innerHTML = '<b>' + p.records.length + '</b> repl' + (p.records.length === 1 ? 'y' : 'ies') + ' · <b>' + Object.keys(nums).length + '</b> number' +
      (Object.keys(nums).length === 1 ? '' : 's') + (p.records.length ? ' · ' + Object.keys(ops).map(function (k) { return esc(k) + ' ' + ops[k]; }).join(', ') : '') +
      (p.unknown.length ? ' · <span class="tag warn">' + p.unknown.length + ' not recognised</span>' : '');
  }

  function runLbs(btn) {
    var s = state.lbs;
    var parsed = LBS.parse(s.text);
    if (!parsed.records.length) return toast('No LBS replies recognised in the text.', 'error');
    var plan = LBS.lookupPlan(parsed.records);
    var results = new Array(plan.length), todo = [];
    plan.forEach(function (p, i) {
      var e = byId(p.apiId);
      if (e && e.configured) todo.push(i); else results[i] = { ok: false, error: apiLabel(e) + UNAVAILABLE_NOTE };
    });
    var card = $('#report-card');
    card.classList.remove('hidden');
    busy(btn, true);
    var done = 0, at = null;
    function next() {
      if (!todo.length || done >= todo.length) return finish();
      var batch = todo.slice(done, done + LBS_BATCH);
      card.innerHTML = '<p class="muted"><span class="spinner"></span> Looking up ' + done + ' / ' + todo.length + ' (cells, series, devices)…</p>';
      return call('lookup_many', { targets: batch.map(function (i) { return plan[i]; }), caseRef: s.caseRef }).then(function (res) {
        at = res.at;
        batch.forEach(function (i, k) { results[i] = res.results[k]; });
      }).then(function () { done += batch.length; return next(); });
    }
    function finish() {
      busy(btn, false);
      s.lbsData = { records: parsed.records, plan: plan, results: results, unknownCount: parsed.unknown.length, at: at };
      s.osintCollected = null;
      buildLbsModel(s, at);
      showReport(s);
    }
    next().catch(function (e) { busy(btn, false); card.innerHTML = '<div class="alert alert-danger">' + esc(e.message || String(e)) + '</div>'; });
  }

  function buildLbsModel(s, stamp) {
    var d = s.lbsData;
    var model = finishModel(LBS.buildModel(LBS.enrich(d.records, d.plan, d.results), s.caseRef));
    model.generatedAt = stamp || d.at;
    if (d.unknownCount) {
      model.blocks.splice(1, 0, { type: 'note', tone: 'warn', text: d.unknownCount + ' piece(s) were not recognised as LBS replies.' });
    }
    if (s.osintCollected && s.osintCollected.all) {
      var extra = finishModel(TRN.buildReport(model.query, [s.osintCollected.all], state.catalog, s.caseRef));
      model.blocks = model.blocks.concat(extra.blocks || []);
    }
    s.model = finishModel(TRN.clientView(model));
    s.shareModel = s.model;
    s.reportId = null;
  }

  // ---- History Tab
  function renderHistory(main) {
    main.innerHTML =
      '<div class="card">' +
        '<div class="row" style="margin-bottom:12px">' +
          '<h2 style="margin:0">Search History (30 Days)</h2>' +
          '<span class="spacer"></span>' +
          '<button class="btn btn-sm" id="hist-refresh" type="button">Reload</button>' +
        '</div>' +
        '<div class="field"><input id="hist-filter" type="search" placeholder="Filter by query or case reference…" value="' + esc(state.history.filter) + '"></div>' +
        '<div id="hist-list"><p class="muted"><span class="spinner"></span> Loading history…</p></div>' +
      '</div>';
    $('#hist-refresh', main).addEventListener('click', function () { loadHistory(); });
    $('#hist-filter', main).addEventListener('input', function (e) {
      state.history.filter = e.target.value;
      paintHistory();
    });
    loadHistory();
  }

  function loadHistory() {
    call('history_list', {}).then(function (res) {
      state.history.entries = res.entries || [];
      state.history.markAfter = state.history.seenAt || 0;
      state.history.entries.forEach(function (x) { var t = Date.parse(x.at); if (t > (state.history.seenAt || 0)) state.history.seenAt = t; });
      paintHistory();
    }, function (e) {
      var box = $('#hist-list');
      if (box) box.innerHTML = '<div class="alert alert-danger">' + esc(e.message || String(e)) + '</div>';
    });
  }

  function paintHistory() {
    var box = $('#hist-list');
    if (!box) return;
    var f = (state.history.filter || '').trim().toLowerCase();
    var list = (state.history.entries || []).filter(function (x) {
      if (!f) return true;
      return (x.query || '').toLowerCase().indexOf(f) !== -1 || (x.caseRef || '').toLowerCase().indexOf(f) !== -1;
    });
    if (!list.length) {
      box.innerHTML = '<div class="empty">No cached searches found.</div>';
      return;
    }
    box.innerHTML = '<div class="table-wrap"><table class="board"><thead><tr><th>Searched</th><th>Query</th><th>Case reference</th><th></th></tr></thead><tbody>' +
      list.map(function (x, i) {
        var fresh = state.history.markAfter && Date.parse(x.at) > state.history.markAfter && !(state.history.cleared || {})[x.at + '|' + x.query];
        return '<tr' + (fresh ? ' class="chg" data-k="' + esc(x.at + '|' + x.query) + '"' : '') + '>' + boardTime(x.at) + '<td class="mono" style="font-weight:500">' + esc(x.query || '') + '</td><td>' + esc(x.caseRef || '—') + '<span class="chg-pill">New</span>' +
          '</td><td style="text-align:right"><button class="btn btn-sm" data-hi="' + i + '" type="button">Open</button></td></tr>';
      }).join('') +
      '</tbody></table></div>';
    holdRows(box, function (tr) { (state.history.cleared = state.history.cleared || {})[tr.dataset.k] = true; });
    $all('button[data-hi]', box).forEach(function (b) {
      var entry = list[Number(b.dataset.hi)];
      b.addEventListener('click', function () { openHistory(entry, b); });
    });
  }

  function openHistory(entry, btn) {
    state.tab = 'search';
    state.search.q = entry.query || '';
    state.search.caseRef = entry.caseRef || '';
    state.search.targets = Array.isArray(entry.targets) ? entry.targets : [];
    render();
    runLookups(state.search.q, state.search.targets, btn || $('#search-btn'), { history: false });
  }

  // ---- Boot & Global Event Wiring
  document.addEventListener('paste', function (e) {
    var el = e.target;
    if (!el || !el.classList || !el.classList.contains('otp-input')) return;
    var cb = e.clipboardData || window.clipboardData;
    var d = cb ? String(cb.getData('text') || '').replace(/\D/g, '').slice(0, 6) : '';
    if (!d) return;
    e.preventDefault();
    el.value = d;
    el.dispatchEvent(new Event('input', { bubbles: true }));
  }, true);

  function boot() {
    if (typeof TRN_TOOLS !== 'undefined') {
      TRN_TOOLS.init({
        call: call,
        toast: toast,
        fail: fail,
        busy: busy,
        render: render,
        initMaps: initMaps,
        catalog: function () { return state.catalog; },
        user: function () { return state.user; },
        switchTab: function (tab) { state.tab = tab; render(); },
        pivotPhone: function (ph) {
          state.tab = 'search';
          state.search.q = ph;
          state.search.chipOn = {};
          render();
          runUniversal();
        }
      });
    }
    if (typeof TRN_CASES !== 'undefined') {
      TRN_CASES.init({
        call: call, toast: toast, busy: busy, modal: modal, closeModal: closeModal,
        user: function () { return state.user; },
        pivotPhone: function (ph) {
          state.tab = 'search'; state.search.q = ph; state.search.chipOn = {};
          render(); runUniversal();
        }
      });
    }
    var cfgBtn = $('#server-cfg-btn');
    if (cfgBtn) cfgBtn.addEventListener('click', showServerConfigModal);

    $all('.tab').forEach(function (t) {
      t.addEventListener('click', function () {
        state.tab = t.dataset.tab;
        render();
      });
    });

    $('#logout-btn').addEventListener('click', function () {
      call('logout', {}, { keepSession: true }).catch(function () {});
      sessionLost('Signed out.');
    });

    ['click', 'keydown', 'scroll'].forEach(function (ev) {
      window.addEventListener(ev, bumpIdle, { passive: true });
    });

    resolveBackend().then(function (ok) {
      if (!ok) {
        authView('SERVER OFFLINE',
          '<div class="alert alert-warning">The Trinetra server is not answering right now. It may be restarting or offline: try again in a few minutes. If it keeps failing, tell your administrator.</div>' +
          '<button class="btn btn-primary" type="button" id="retry-conn" style="width:100%">Configure Server URL</button>',
          false
        );
        $('#retry-conn').addEventListener('click', showServerConfigModal);
        return;
      }

      var qs = new URLSearchParams(window.location.search);
      var verifyToken = qs.get('verify');
      if (verifyToken) {
        runVerify(verifyToken);
        return;
      }

      if (store.get('trn_c_tok')) {
        call('me', {}, { keepSession: true }).then(function (res) {
          state.user = res.user;
          enterApp();
        }, function () {
          store.del('trn_c_tok');
          showLogin();
        });
      } else {
        showLogin();
      }
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
