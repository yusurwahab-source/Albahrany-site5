/* Albahrany Group — the one request form (studies, projects, quotations, consultations, inquiries).
   The same markup is used on the contact page and in the dialog that opens from any "request" button.
   - Saved on the server: the visitor sees the reference number. Only then is the request called received.
   - Anything else (no connection, server error, rate limit): nothing is called sent; the visitor gets the
     request as text to send by WhatsApp or email themselves.
   Settings: assets/form-config.js. Services and request types come from the page (built from _build/services.json). */
(function () {
  if (window.AB_REQUEST) return;
  var cfg = window.ALBAHRANY_FORM || {};
  var htmlLang = document.documentElement.lang;
  var L = htmlLang === 'en' ? 'en' : (htmlLang === 'ckb' ? 'ku' : 'ar');

  var T = {
    ar: {
      type: 'يرجى اختيار نوع الطلب.',
      services: 'يرجى اختيار خدمة واحدة على الأقل.',
      name: 'يرجى كتابة الاسم أو اسم الجهة.',
      phone: 'يرجى كتابة رقم هاتف صحيح مع رمز الدولة إن أمكن، مثل ⁦+964 7XX XXX XXXX⁩.',
      email: 'صيغة البريد الإلكتروني غير صحيحة، مثل name@example.com.',
      details: 'يرجى كتابة وصف مختصر للطلب (10 أحرف على الأقل).',
      fileCount: function (n) { return 'يمكن إرفاق ' + n + ' ملفات كحد أقصى.'; },
      fileSize: function (f, n) { return 'الملف «' + f + '» أكبر من ' + n + ' ميغابايت.'; },
      fileTotal: function (n) { return 'مجموع حجم الملفات أكبر من ' + n + ' ميغابايت.'; },
      fileType: function (f) { return 'نوع الملف «' + f + '» غير مسموح.'; },
      summary: function (n) { return n === 1 ? 'يوجد حقل واحد يحتاج إلى تصحيح.' : 'توجد ' + n + ' حقول تحتاج إلى تصحيح.'; },
      sending: 'جارٍ الإرسال…', uploading: function (p) { return 'جارٍ الإرسال… ' + p + '٪'; },
      remove: 'إزالة', busy: 'وصلنا عدد كبير من الطلبات من هذا الاتصال. حاول بعد قليل، أو أرسل النص أدناه عبر واتساب أو البريد الإلكتروني.',
      heading: 'طلب جديد من الموقع', lType: 'نوع الطلب', lServices: 'الخدمات', lName: 'الاسم', lPhone: 'الهاتف',
      lEmail: 'البريد الإلكتروني', lLoc: 'موقع المشروع', lTitle: 'العنوان', lDetails: 'التفاصيل'
    },
    en: {
      type: 'Please choose the request type.',
      services: 'Please choose at least one service.',
      name: 'Please enter your name or company.',
      phone: 'Please enter a valid phone number, ideally with the country code, e.g. +964 7XX XXX XXXX.',
      email: 'This email address doesn’t look right, e.g. name@example.com.',
      details: 'Please describe the request briefly (at least 10 characters).',
      fileCount: function (n) { return 'You can attach up to ' + n + ' files.'; },
      fileSize: function (f, n) { return '“' + f + '” is larger than ' + n + ' MB.'; },
      fileTotal: function (n) { return 'The files add up to more than ' + n + ' MB.'; },
      fileType: function (f) { return '“' + f + '” is not an allowed file type.'; },
      summary: function (n) { return n === 1 ? 'One field needs correcting.' : n + ' fields need correcting.'; },
      sending: 'Sending…', uploading: function (p) { return 'Sending… ' + p + '%'; },
      remove: 'Remove', busy: 'We have received many requests from this connection. Please try again shortly, or send the text below by WhatsApp or email.',
      heading: 'New request from the website', lType: 'Request type', lServices: 'Services', lName: 'Name', lPhone: 'Phone',
      lEmail: 'Email', lLoc: 'Project location', lTitle: 'Title', lDetails: 'Details'
    },
    ku: {
      type: 'تکایە جۆری داواکارییەکە هەڵبژێرە.',
      services: 'تکایە لانیکەم یەک خزمەتگوزاری هەڵبژێرە.',
      name: 'تکایە ناو یان ناوی دامەزراوەکە بنووسە.',
      phone: 'تکایە ژمارەی تەلەفۆنێکی دروست بنووسە، باشترە لەگەڵ کۆدی وڵات، وەک ⁦+964 7XX XXX XXXX⁩.',
      email: 'شێوەی ئیمەیڵەکە دروست نییە، وەک name@example.com.',
      details: 'تکایە کورتەیەک دەربارەی داواکارییەکە بنووسە (لانیکەم 10 پیت).',
      fileCount: function (n) { return 'دەتوانیت تا ' + n + ' فایل هاوپێچ بکەیت.'; },
      fileSize: function (f, n) { return 'فایلی «' + f + '» لە ' + n + ' مێگابایت گەورەترە.'; },
      fileTotal: function (n) { return 'کۆی قەبارەی فایلەکان لە ' + n + ' مێگابایت زیاترە.'; },
      fileType: function (f) { return 'جۆری فایلی «' + f + '» ڕێگەپێدراو نییە.'; },
      summary: function (n) { return n === 1 ? 'خانەیەک پێویستی بە ڕاستکردنەوە هەیە.' : n + ' خانە پێویستیان بە ڕاستکردنەوە هەیە.'; },
      sending: 'لە ناردندایە…', uploading: function (p) { return 'لە ناردندایە… ' + p + '%'; },
      remove: 'لابردن', busy: 'ژمارەیەکی زۆر داواکاریمان لەم پەیوەندییەوە پێگەیشتووە. تکایە کەمێکی تر هەوڵ بدەرەوە، یان دەقی خوارەوە بە واتسئاپ یان ئیمەیڵ بنێرە.',
      heading: 'داواکارییەکی نوێ لە ماڵپەڕەوە', lType: 'جۆری داواکاری', lServices: 'خزمەتگوزارییەکان', lName: 'ناو', lPhone: 'تەلەفۆن',
      lEmail: 'ئیمەیڵ', lLoc: 'شوێنی پڕۆژە', lTitle: 'ناونیشان', lDetails: 'وردەکاری'
    }
  };
  var t = T[L];
  var EXT = ['pdf', 'jpg', 'jpeg', 'png', 'webp', 'dwg', 'dxf', 'doc', 'docx', 'xls', 'xlsx'];
  var MAX_FILES = cfg.maxFiles || 5, MAX_MB = cfg.maxFileMB || 10, MAX_TOTAL = cfg.maxTotalMB || 25;

  function uuid() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    return 'x' + Date.now().toString(36) + Math.random().toString(36).slice(2);
  }

  /* ---------- Turnstile (loaded only when a form is shown) ---------- */
  var tsLoading = null;
  function loadTurnstile() {
    if (!cfg.turnstileSiteKey) return Promise.resolve(null);
    if (window.turnstile) return Promise.resolve(window.turnstile);
    if (tsLoading) return tsLoading;
    tsLoading = new Promise(function (resolve) {
      var s = document.createElement('script');
      s.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
      s.async = true;
      s.onload = function () { resolve(window.turnstile || null); };
      s.onerror = function () { resolve(null); };
      document.head.appendChild(s);
    });
    return tsLoading;
  }

  /* ---------- one form ---------- */
  function Form(root) {
    var self = this;
    function $(id) { return root.querySelector('#' + id); }
    var form = $('requestForm'), result = $('rqResult');
    var files = [], token = '', widget = null, idem = uuid(), lastText = '';

    var rules = {
      rqType: function () { return !!$('rqType').value; },
      rqServices: function () { return !!form.querySelector('input[name="services"]:checked'); },
      rqName: function (v) { return v.length >= 2; },
      rqPhone: function (v) { var d = v.replace(/[\s()\-.]/g, ''); return /^\+?\d{7,15}$/.test(d); },
      rqEmail: function (v) { return !v || /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v); },
      rqDetails: function (v) { return v.length >= 10; }
    };
    var msgKey = { rqType: 'type', rqServices: 'services', rqName: 'name', rqPhone: 'phone', rqEmail: 'email', rqDetails: 'details' };
    function val(id) { var el = $(id); return el && el.value ? el.value.trim() : ''; }
    function setError(id, text) {
      var el = $(id), msg = $(id + 'Err');
      if (!el || !msg) return;
      if (text) { el.setAttribute('aria-invalid', 'true'); msg.textContent = text; msg.hidden = false; }
      else { el.removeAttribute('aria-invalid'); msg.hidden = true; msg.textContent = ''; }
    }
    function check(id) { var ok = rules[id](val(id)); setError(id, ok ? '' : t[msgKey[id]]); return ok; }
    Object.keys(rules).forEach(function (id) {
      var el = $(id);
      var again = function () { if (el.getAttribute('aria-invalid') === 'true') check(id); };
      el.addEventListener('input', again);
      el.addEventListener('change', again);
      if (id !== 'rqServices') el.addEventListener('blur', function () { if (val(id)) check(id); });
    });

    /* files */
    function fileError() {
      if (files.length > MAX_FILES) return t.fileCount(MAX_FILES);
      var total = 0;
      for (var i = 0; i < files.length; i++) {
        var f = files[i], ext = (f.name.split('.').pop() || '').toLowerCase();
        if (EXT.indexOf(ext) === -1) return t.fileType(f.name);
        if (f.size > MAX_MB * 1048576) return t.fileSize(f.name, MAX_MB);
        total += f.size;
      }
      if (total > MAX_TOTAL * 1048576) return t.fileTotal(MAX_TOTAL);
      return '';
    }
    function size(n) { return n < 1048576 ? Math.max(1, Math.round(n / 1024)) + ' KB' : (n / 1048576).toFixed(1) + ' MB'; }
    function renderFiles() {
      var list = $('rqFileList');
      list.textContent = '';
      files.forEach(function (f, i) {
        var li = document.createElement('li');
        var name = document.createElement('span'); name.className = 'fn'; name.dir = 'ltr'; name.textContent = f.name;
        var sz = document.createElement('span'); sz.className = 'fs'; sz.dir = 'ltr'; sz.textContent = size(f.size);
        var b = document.createElement('button'); b.type = 'button'; b.className = 'file-remove'; b.textContent = t.remove;
        b.setAttribute('aria-label', t.remove + ': ' + f.name);
        b.addEventListener('click', function () { files.splice(i, 1); renderFiles(); $('rqFiles').focus(); });
        li.appendChild(name); li.appendChild(sz); li.appendChild(b); list.appendChild(li);
      });
      var err = fileError();
      setError('rqFiles', err);
      return !err;
    }
    $('rqFiles').addEventListener('change', function () {
      var picked = Array.prototype.slice.call(this.files || []);
      files = files.concat(picked);
      this.value = '';
      renderFiles();
    });

    /* Turnstile */
    function startTurnstile() {
      if (widget !== null || !cfg.turnstileSiteKey) return;
      widget = 'loading';
      loadTurnstile().then(function (ts) {
        if (!ts) { widget = null; return; }
        widget = ts.render($('rqTurnstile'), {
          sitekey: cfg.turnstileSiteKey, language: L === 'en' ? 'en' : 'ar', size: 'flexible', appearance: 'interaction-only',
          callback: function (v) { token = v; },
          'expired-callback': function () { token = ''; },
          'error-callback': function () { token = ''; }
        });
      });
    }
    function waitToken() {
      if (!cfg.turnstileSiteKey || token) return Promise.resolve(token);
      return new Promise(function (resolve) {
        var n = 0, iv = setInterval(function () {
          if (token || ++n > 40) { clearInterval(iv); resolve(token); }
        }, 200);
      });
    }

    /* compose (for the WhatsApp / email hand-off) */
    function compose() {
      var type = $('rqType');
      var svc = Array.prototype.map.call(form.querySelectorAll('input[name="services"]:checked'), function (c) {
        return c.parentNode.textContent.trim();
      });
      var lines = [t.heading, ''];
      if (type.value) lines.push(t.lType + ': ' + type.options[type.selectedIndex].text.trim());
      lines.push(t.lServices + ': ' + svc.join('، '));
      lines.push(t.lName + ': ' + val('rqName'));
      lines.push(t.lPhone + ': ' + val('rqPhone'));
      if (val('rqEmail')) lines.push(t.lEmail + ': ' + val('rqEmail'));
      if (val('rqLocation')) lines.push(t.lLoc + ': ' + val('rqLocation'));
      if (val('rqTitle')) lines.push(t.lTitle + ': ' + val('rqTitle'));
      lines.push('', t.lDetails + ':', val('rqDetails'));
      return lines.join('\n');
    }

    function show(state, message) {
      Array.prototype.forEach.call(result.querySelectorAll('[data-state]'), function (el) {
        el.hidden = el.getAttribute('data-state').split(' ').indexOf(state) === -1;
      });
      if (!root.closest('dialog')) Array.prototype.forEach.call(result.querySelectorAll('[data-close]'), function (el) { el.hidden = true; });
      result.className = 'result is-' + state;
      if (state === 'failed') {
        lastText = compose();
        $('rqPreview').value = lastText;
        $('rqWa').href = 'https://wa.me/' + (cfg.whatsappNumber || '') + '?text=' + encodeURIComponent(lastText);
        $('rqMail').href = 'mailto:' + (cfg.handoffEmail || '') + '?subject=' + encodeURIComponent(t.heading) + '&body=' + encodeURIComponent(lastText);
        var fm = $('rqFailMsg');
        if (!fm.getAttribute('data-default')) fm.setAttribute('data-default', fm.textContent);
        fm.textContent = message || fm.getAttribute('data-default');
      }
      form.hidden = true;
      result.hidden = false;
      result.focus();
    }

    $('rqRetry').addEventListener('click', function () { result.hidden = true; form.hidden = false; $('rqSubmit').focus(); });
    $('rqNew').addEventListener('click', function () { self.reset(); $('rqType').focus(); });

    this.reset = function () {
      form.reset(); files = []; renderFiles(); idem = uuid(); token = '';
      Object.keys(rules).forEach(function (id) { setError(id, ''); });
      $('rqStatus').hidden = true; $('rqProgress').textContent = '';
      result.hidden = true; form.hidden = false;
      if (widget && widget !== 'loading' && window.turnstile) window.turnstile.reset(widget);
    };
    this.isSent = function () { return !result.hidden && result.classList.contains('is-sent'); };
    this.select = function (key) {
      if (!key) return;
      var box = form.querySelector('input[name="services"][value="' + key + '"]');
      if (box) box.checked = true;
    };
    this.focusFirst = function () { $('rqType').focus(); };
    this.start = startTurnstile;

    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var bad = [];
      Object.keys(rules).forEach(function (id) { if (!check(id)) bad.push(id); });
      if (!renderFiles()) bad.push('rqFiles');
      var s = $('rqStatus');
      if (bad.length) {
        s.textContent = t.summary(bad.length); s.hidden = false;
        var el = $(bad[0]);
        (el.tagName === 'FIELDSET' ? el.querySelector('input') : el).focus();
        return;
      }
      s.hidden = true;
      if (val('rqWebsite')) return; // spam trap

      var btn = $('rqSubmit'), prog = $('rqProgress');
      btn.disabled = true; prog.textContent = t.sending;
      waitToken().then(function (tok) {
        var data = new FormData();
        data.append('type', $('rqType').value);
        Array.prototype.forEach.call(form.querySelectorAll('input[name="services"]:checked'), function (c) { data.append('services', c.value); });
        ['name', 'phone', 'email', 'location', 'title', 'details'].forEach(function (k) {
          data.append(k, val('rq' + k.charAt(0).toUpperCase() + k.slice(1)));
        });
        files.forEach(function (f) { data.append('files', f, f.name); });
        data.append('lang', L);
        data.append('page', location.pathname);
        data.append('source', root.closest('dialog') ? 'dialog' : 'contact');
        data.append('idem', idem);
        data.append('cf-turnstile-response', tok || '');

        var xhr = new XMLHttpRequest();
        xhr.open('POST', cfg.endpoint || '/api/requests');
        xhr.setRequestHeader('Accept', 'application/json');
        xhr.timeout = 120000;
        xhr.upload.onprogress = function (ev) {
          if (ev.lengthComputable && files.length) prog.textContent = t.uploading(Math.round(ev.loaded / ev.total * 100));
        };
        var done = function () {
          btn.disabled = false; prog.textContent = '';
          token = '';
          if (widget && widget !== 'loading' && window.turnstile) window.turnstile.reset(widget);
        };
        xhr.onload = function () {
          var body = null;
          try { body = JSON.parse(xhr.responseText); } catch (er) { body = null; }
          done();
          if (xhr.status === 201 && body && body.ok && body.ref) {
            $('rqRef').textContent = body.ref;
            show('sent');
            idem = uuid();
            return;
          }
          if (xhr.status === 422 && body && body.fields) {
            var first = null;
            Object.keys(body.fields).forEach(function (k) {
              var id = { type: 'rqType', services: 'rqServices', name: 'rqName', phone: 'rqPhone', email: 'rqEmail', details: 'rqDetails', files: 'rqFiles' }[k];
              if (id) { setError(id, id === 'rqFiles' ? (body.fields[k] || '') : t[msgKey[id]]); first = first || id; }
            });
            if (first) {
              s.textContent = t.summary(Object.keys(body.fields).length); s.hidden = false;
              var fe = $(first); (fe.tagName === 'FIELDSET' ? fe.querySelector('input') : fe).focus();
              return;
            }
          }
          show('failed', xhr.status === 429 ? t.busy : '');
        };
        xhr.onerror = xhr.ontimeout = function () { done(); show('failed'); };
        xhr.send(data);
      });
    });
  }

  /* ---------- dialog ---------- */
  var dialogForm = null, dialog = null, opener = null;
  function ensureDialog() {
    if (dialog) return true;
    var tpl = document.getElementById('requestTpl');
    if (!tpl || !window.HTMLDialogElement) return false;
    var frag = tpl.content.cloneNode(true);
    document.body.appendChild(frag);
    dialog = document.body.querySelector('dialog.req-dialog:last-of-type');
    dialogForm = new Form(dialog.querySelector('[data-request-root]'));
    dialog.addEventListener('click', function (e) {
      if (e.target === dialog || e.target.closest('[data-close]')) dialog.close();
    });
    dialog.addEventListener('close', function () {
      document.body.classList.remove('dialog-open');
      if (dialogForm.isSent()) dialogForm.reset();
      if (opener) opener.focus();
    });
    return true;
  }

  window.AB_REQUEST = {
    open: function (serviceKey, from) {
      if (!ensureDialog()) return false;
      opener = from || document.activeElement;
      dialogForm.select(serviceKey);
      document.body.classList.add('dialog-open');
      dialog.showModal();
      dialogForm.focusFirst();
      dialogForm.start();
      return true;
    }
  };

  /* contact page: the form is part of the page */
  var inline = document.querySelector('main [data-request-root]');
  if (inline) {
    var f = new Form(inline);
    var q = /[?&]service=([\w-]+)/.exec(location.search);
    f.select(q ? q[1] : document.body.getAttribute('data-service'));
    f.start();
  }
})();
