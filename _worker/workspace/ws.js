/* Albahrany Group staff workspace: projects, folders, files and one checklist per project.
   Mobile first. Everything users typed is put on the page as text (never as HTML).
   Screens (in the address hash, so the phone's back button works):
     #/            home: Maha's card, unread conversations, open tasks, projects
     #/projects    projects + search
     #/files       file search and the newest files of every project
     #/tasks       open checklist items of every project
     #/chats       every project chat, latest message and unread count
     #/f/<id>      a project or folder: its files
     #/f/<id>/tasks  the project's checklist
     #/f/<id>/chat   the project's chat
     #/f/<id>/ai     the project's assistant: report, chat summary, questions
     #/ai          Maha (the AI assistant): daily report, alerts, questions
     #/search/<q>  search results
     #/trash       deleted files (administrator) */
(function () {
  'use strict';
  var API = '/api/workspace/';
  var app = document.getElementById('app');
  // If start-up fails (a script error, or the first request never answers), say so in Arabic with a
  // way out, instead of leaving «جارٍ التحميل…» or an empty page. Cleared once the first screen is drawn.
  var booted = false;
  function bootFail() {
    if (booted) return;
    booted = true;
    var app = document.getElementById('app');
    if (!app) return;
    app.textContent = '';
    var p = document.createElement('p'); p.className = 'banner';
    p.textContent = 'تعذّر تشغيل مساحة العمل على هذا الجهاز. أعد تحميل الصفحة، وإن تكرر ذلك فحدّث المتصفح أو جرّب متصفحاً آخر، أو سجّل الخروج ثم ادخل من جديد.';
    var b = document.createElement('button'); b.type = 'button'; b.className = 'btn'; b.textContent = 'إعادة تحميل الصفحة';
    b.addEventListener('click', function () { location.reload(); });
    var a = document.createElement('a'); a.className = 'btn light'; a.href = '/cdn-cgi/access/logout'; a.textContent = 'تسجيل الخروج';
    var d = document.createElement('div'); d.className = 'retry'; d.appendChild(b); d.appendChild(a);
    app.appendChild(p); app.appendChild(d);
  }
  // both do nothing once the first screen is drawn (bootFail returns when booted)
  window.addEventListener('error', function () { bootFail(); });
  window.addEventListener('unhandledrejection', function () { bootFail(); });
  var bootTimer = setTimeout(bootFail, 25000);
  function bootDone() { booted = true; clearTimeout(bootTimer); }

  var ME = { email: '', admin: false, limits: { singleMax: 20 * 1048576, maxFileBytes: 2 * 1073741824 } };
  var view = { folderId: null };
  /** The assistant's identity (owner decision 2026-12-12): always shown as an AI assistant. */
  var MAHA = { name: 'ست مها', title: 'سكرتيرة مجموعة البحراني الذكية', note: 'مساعدة ذكاء اصطناعي' };

  var ERR = {
    network: 'تعذر الاتصال. تحقق من الإنترنت ثم أعد المحاولة.',
    // voice messages
    voice_unsupported: 'هذا المتصفح لا يدعم تسجيل الصوت. حدّث المتصفح أو جرّب متصفحًا آخر.',
    mic_denied: 'لم يُسمح باستخدام الميكروفون. اسمح لهذا الموقع باستخدام الميكروفون من إعدادات المتصفح، ثم أعد المحاولة.',
    mic_missing: 'لم يُعثر على ميكروفون في هذا الجهاز.',
    mic_busy: 'الميكروفون مستخدم في تطبيق آخر. أغلقه ثم أعد المحاولة.',
    voice_format: 'صيغة التسجيل غير مدعومة. حدّث المتصفح ثم أعد التسجيل.',
    voice_size: 'التسجيل أكبر من المسموح. سجّل رسالة أقصر.',
    voice_long: 'التسجيل أطول من دقيقة. سجّل رسالة أقصر.',
    voice_length: 'التسجيل فارغ. أعد التسجيل.',
    session: 'انتهت جلسة الدخول. أعد تحميل الصفحة وسجّل الدخول من جديد.',
    unauthorized: 'انتهت جلسة الدخول. أعد تحميل الصفحة وسجّل الدخول من جديد.',
    too_large: 'الملف أكبر من الحد المسموح (2 غيغابايت).',
    exists: 'يوجد عنصر بهذا الاسم في المكان نفسه. اختر اسمًا آخر.',
    name: 'الاسم غير صالح.',
    text: 'اكتب نص المهمة أولًا.',
    empty: 'الملف فارغ.',
    not_empty: 'المجلد ليس فارغًا. انقل ما فيه أو احذفه أولًا.',
    trash_not_empty: 'في هذا المجلد ملفات محذوفة تنتظر المدير في سلة المحذوفات.',
    admin_only: 'هذا الإجراء للمدير فقط.',
    not_found: 'العنصر غير موجود، ربما حُذف أو نُقل. حدّث الصفحة.',
    depth: 'لا يمكن إنشاء مجلدات أعمق من ذلك.',
    short: 'اكتب حرفين على الأقل للبحث.',
    incomplete: 'لم يكتمل رفع الملف. أعد المحاولة.',
    csrf: 'رُفض الطلب. أعد تحميل الصفحة.',
    // agenda and phone notifications (V2 Phase 3)
    title: 'اكتب عنوانًا للموعد (حتى ١٢٠ حرفًا).',
    date: 'التاريخ أو الوقت غير صالح.',
    range: 'المدة غير صالحة: النهاية قبل البداية، أو الموعد أطول من المسموح (١٤ يومًا للموعد المحدد بوقت، ٦٠ يومًا لطوال اليوم).',
    remind: 'وقت التذكير غير صالح.',
    project: 'المشروع غير موجود. ربما حُذف.',
    too_long: 'النص أطول من المسموح.',
    changed_event: 'عدّل شخص آخر هذا الموعد قبل قليل. ما كتبته ما زال في النموذج: احفظه ليحل محل تعديله، أو ألغِ.',
    has_events: 'للمشروع مواعيد قائمة في الأجندة. ألغِها أو عدّلها لتُفصل عن المشروع، ثم احذفه.',
    endpoint: 'هذا المتصفح يستخدم خدمة تنبيهات غير مدعومة.',
    push_off: 'التنبيهات غير مفعّلة في مساحة العمل بعد.',
    no_device: 'لم تُفعَّل التنبيهات على أي جهاز لك.',
    push_denied: 'لم يُسمح بالتنبيهات. يمكنك السماح بها من إعدادات المتصفح.',
    test_wait: 'أُرسل تنبيه تجريبي قبل أقل من دقيقة. انتظر قليلًا.',
    has_saved_messages: 'في محادثة المشروع رسائل أو ملخصات محفوظة. ألغِ حفظها أولًا.',
    // moving, copying and the file card
    is_project: 'لا يمكن نقل مشروع إلى داخل مشروع آخر.',
    into_itself: 'لا يمكن نقل المجلد إلى داخله أو إلى أحد مجلداته.',
    to_top: 'اختر مشروعًا أو مجلدًا وجهةً للنقل.',
    tree_busy: 'يُنقل مجلد آخر الآن. حاول بعد لحظات.',
    changed: 'تغيّر المجلد أثناء العملية. حدّث الصفحة وأعد المحاولة.',
    copy_failed: 'تعذر نسخ الملف. أعد المحاولة.',
    missing: 'محتوى الملف غير موجود في التخزين. أبلغ المدير.',
    category: 'التصنيف غير صالح.',
    description: 'الوصف أطول من 300 حرف.',
    ids: 'اختر ملفًا واحدًا على الأقل.',
    // assistant
    ai_not_configured: 'ست مها غير مُفعّلة بعد: لم يُضبط مفتاح Claude API. التنبيهات تعمل دونها.',
    ai_off: 'أوقف المدير ست مها مؤقتًا. التنبيهات تعمل دونها.',
    budget: 'بلغ استخدام ست مها حد الميزانية الشهرية. تعود في بداية الشهر القادم.',
    credits: 'نفد رصيد Claude API لهذا الشهر. تعود ست مها عند وصول الرصيد التالي.',
    ai_limit: 'بلغت الحد اليومي لطلبات ست مها. حاول غدًا.',
    ai_busy: 'خدمة الذكاء الاصطناعي مشغولة الآن. حاول بعد دقيقة.',
    ai_user_busy: 'لديك طلب آخر لست مها قيد التنفيذ. انتظر حتى ينتهي ثم حاول.',
    ai_changed: 'تغيّرت الملفات المتاحة لست مها أثناء كتابة التقرير. أعد المحاولة.',
    ai_unavailable: 'تعذر الوصول إلى خدمة الذكاء الاصطناعي. حاول بعد قليل.',
    ai_auth: 'مفتاح Claude API غير صالح. أبلغ المدير.',
    refused: 'لم تستطع ست مها الإجابة عن هذا الطلب. أعد صياغته.',
    busy: 'يجري إنشاء هذا التقرير الآن. انتظر قليلًا ثم حدّث الصفحة.',
    no_messages: 'لا توجد رسائل في محادثة المشروع لتلخيصها.',
    question: 'اكتب سؤالك أولًا.',
  };
  function errText(e) { return ERR[e && e.code] || 'حدث خطأ. حاول مرة أخرى.'; }

  // ---------------------------------------------------------------- helpers
  function h(tag, attrs) {
    var el = document.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) {
      var v = attrs[k];
      if (v == null || v === false) return;
      if (k === 'class') el.className = v;
      else if (k === 'text') el.textContent = v;
      else if (k.slice(0, 2) === 'on') el.addEventListener(k.slice(2), v);
      else if (k === 'value') el.value = v;
      else if (k === 'checked') el.checked = !!v;
      else el.setAttribute(k, v === true ? '' : v);
    });
    for (var i = 2; i < arguments.length; i++) add(el, arguments[i]);
    return el;
  }
  function add(el, c) {
    if (c == null || c === false) return;
    if (Array.isArray(c)) c.forEach(function (x) { add(el, x); });
    else el.appendChild(typeof c === 'object' ? c : document.createTextNode(String(c)));
  }
  function icon(name, cls) {
    var s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    s.setAttribute('class', 'ic' + (cls ? ' ' + cls : ''));
    s.setAttribute('aria-hidden', 'true');
    var u = document.createElementNS('http://www.w3.org/2000/svg', 'use');
    u.setAttribute('href', '#i-' + name);
    s.appendChild(u);
    return s;
  }
  function clear(el) { while (el.firstChild) el.removeChild(el.firstChild); return el; }
  function fail(code, status) { var e = new Error(code); e.code = code; e.status = status; return e; }

  function api(method, path, body) {
    var opt = { method: method, headers: { 'X-AB-WS': '1', Accept: 'application/json' }, credentials: 'same-origin', redirect: 'manual' };
    if (window.Blob && body instanceof Blob) { opt.headers['Content-Type'] = body.type || 'application/octet-stream'; opt.body = body; } // a voice recording, sent as is
    else if (body !== undefined) { opt.headers['Content-Type'] = 'application/json'; opt.body = JSON.stringify(body); }
    return fetch(API + path, opt).then(function (r) {
      if (r.type === 'opaqueredirect' || r.status === 0 || r.status === 401) throw fail('session', r.status);
      return r.json().catch(function () { throw fail('session', r.status); }).then(function (d) {
        if (!r.ok || !d.ok) { var e2 = fail(d.error || 'server', r.status); e2.data = d; throw e2; }
        return d;
      });
    }, function () { throw fail('network'); });
  }

  var toastTimer;
  function toast(msg, isErr) {
    var t = document.getElementById('toast');
    t.textContent = msg;
    t.className = 'toast' + (isErr ? ' err' : '');
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.hidden = true; }, isErr ? 6000 : 2500);
  }

  var NUM = new Intl.NumberFormat('ar-IQ', { maximumFractionDigits: 1 });
  function size(b) {
    if (b < 1024) return NUM.format(b) + ' بايت';
    if (b < 1048576) return NUM.format(b / 1024) + ' كيلوبايت';
    if (b < 1073741824) return NUM.format(b / 1048576) + ' ميغابايت';
    return NUM.format(b / 1073741824) + ' غيغابايت';
  }
  function date(iso) {
    try { return new Date(iso).toLocaleDateString('ar-IQ', { year: 'numeric', month: 'short', day: 'numeric' }); } catch (e) { return ''; }
  }
  function person(email) { return String(email || '').split('@')[0]; }
  function fileIcon(name) { return /\.(jpe?g|png|webp|heic|gif)$/i.test(name) ? 'image' : 'file'; }

  // ---------------------------------------------------------------- sheet (dialog)
  var dlg = document.getElementById('dlg');
  /** opts: { title, body: [nodes], actions: [{ label, cls, value, onclick }] } -> Promise(value) */
  function sheet(opts) {
    var title = document.getElementById('dlgTitle');
    var bodyEl = clear(document.getElementById('dlgBody'));
    var acts = clear(document.getElementById('dlgActions'));
    title.textContent = opts.title || '';
    add(bodyEl, opts.body || []);
    (opts.actions || []).filter(Boolean).forEach(function (a) {
      if (a.href) add(acts, h('a', { class: 'btn block ' + (a.cls || ''), href: a.href, download: a.download ? '' : null, target: a.target || null, rel: a.target ? 'noopener' : null, onclick: function () { dlg.close('link'); } }, a.label));
      else add(acts, h('button', { class: 'btn block ' + (a.cls || ''), value: a.value || '', type: a.submit ? 'submit' : 'button', onclick: a.submit ? null : function () { dlg.close(a.value || ''); } }, a.label));
    });
    return new Promise(function (resolve) {
      dlg.returnValue = '';
      dlg.addEventListener('close', function done() { dlg.removeEventListener('close', done); resolve(dlg.returnValue); }, { once: true });
      dlg.showModal();
      var first = bodyEl.querySelector('input, textarea, select');
      if (first && !opts.noFocus) { first.focus(); if (first.select && opts.selectStem) selectStem(first); }
    });
  }
  function selectStem(input) {
    var v = input.value, dot = v.lastIndexOf('.');
    try { input.setSelectionRange(0, dot > 0 ? dot : v.length); } catch (e) { /* not supported */ }
  }
  /** A sheet with one text field; resolves to the trimmed text or null. */
  function ask(title, label, value, okLabel, multiline, selectStemFlag) {
    var field = multiline ? h('textarea', { name: 'v', maxlength: '500', required: true }) : h('input', { type: 'text', name: 'v', maxlength: '150', required: true, autocomplete: 'off', enterkeyhint: 'done' });
    field.value = value || '';
    return sheet({ title: title, body: [h('label', null, label, field)], selectStem: selectStemFlag,
      actions: [{ label: okLabel || 'حفظ', value: 'ok', submit: true }, { label: 'إلغاء', cls: 'light', value: 'cancel' }] })
      .then(function (v) { var t = field.value.trim(); return v === 'ok' && t ? t : null; });
  }

  // ---------------------------------------------------------------- router
  var routeSeq = 0;
  /** Wraps a callback so that it runs only if the person is still on the screen that asked for it:
   *  a slow answer must never draw an old screen over the one they have moved to. */
  function live(fn) { var s = routeSeq; return function () { if (s === routeSeq) return fn.apply(null, arguments); }; }
  function route() {
    routeSeq++;
    view.announce = routeSeq > 1; // screen readers: say the new page's heading after a section change
    var hash = location.hash.replace(/^#\/?/, '');
    var m;
    document.querySelectorAll('details.menu').forEach(function (d) { d.open = false; });
    stopChat();
    if ((m = hash.match(/^f\/(\d+)(?:\/(tasks|chat|ai))?$/))) { navState('projects'); return showFolder(+m[1], m[2] || 'files'); }
    if ((m = hash.match(/^search\/(.*)$/))) { navState('files'); return showSearch(safeDecode(m[1])); }
    if (hash === 'projects') { navState('projects'); return showProjects(); }
    if (hash === 'files') { navState('files'); return showFiles(); }
    if (hash === 'tasks') { navState('tasks'); return showTasks(); }
    if (hash === 'chats') { navState('chats'); return showChats(); }
    if (hash === 'ai') { navState('ai'); return showAi(); }
    if ((m = hash.match(/^agenda(?:\/(day|week|month)\/(\d{4}-\d{2}-\d{2}))?$/))) { navState('agenda'); return showAgenda(m[1], m[2]); }
    if (hash === 'trash') { navState(null); return showTrash(); }
    navState('home');
    return showHome();
  }
  function safeDecode(s) { try { return decodeURIComponent(s); } catch (e) { return ''; } }
  function go(h2) { if (location.hash === h2) route(); else location.hash = h2; }
  function render(nodes) { view.folderId = null; app.classList.remove('chat-mode'); document.body.classList.remove('in-chat'); clear(app); add(app, nodes); window.scrollTo(0, 0); announce(); }
  /** After a section change, moves focus to the page's main heading so screen readers read it. */
  function announce() {
    if (!view.announce) return;
    var h1 = app.querySelector('h1');
    if (!h1) return; // still loading: the next render has it
    view.announce = false;
    h1.setAttribute('tabindex', '-1');
    try { h1.focus({ preventScroll: true }); } catch (e) { h1.focus(); }
  }
  function failView(e) {
    render([h('p', { class: 'banner' }, errText(e)), e.code === 'session' || e.code === 'network'
      ? h('button', { class: 'btn', type: 'button', onclick: function () { location.reload(); } }, 'إعادة تحميل الصفحة')
      : h('div', { class: 'retry' }, h('button', { class: 'btn', type: 'button', onclick: function () { route(); } }, 'إعادة المحاولة'),
        h('a', { class: 'btn light', href: '#/' }, 'الرئيسية'))]);
  }

  // ---------------------------------------------------------------- navigation (index.html #nav)
  var nav = document.getElementById('nav');
  function navState(sec) {
    nav.querySelectorAll('a[data-sec]').forEach(function (a) {
      if (a.getAttribute('data-sec') === sec) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
    });
    // on phones «المزيد» stands for the sections it holds
    var inMore = sec === 'files' || sec === 'tasks' || sec === 'agenda';
    if (inMore) navMore.setAttribute('aria-current', 'page'); else navMore.removeAttribute('aria-current');
  }
  /** The unread badge on Conversations (and on «المزيد» never: it is not in it). */
  function setUnread(n) {
    var b = document.getElementById('chatsBadge');
    b.hidden = !n;
    b.textContent = n > 99 ? '+' + NUM.format(99) : NUM.format(n || 0);
    document.getElementById('chatsSr').textContent = n ? '، ' + unreadText(n) : '';
  }
  /** «رسالة غير مقروءة واحدة» / «رسالتان …» / «3 رسائل …» / «11 رسالة …» */
  function unreadText(n) {
    return n === 1 ? 'رسالة واحدة غير مقروءة' : n === 2 ? 'رسالتان غير مقروءتين' : NUM.format(n) + (n % 100 >= 3 && n % 100 <= 10 ? ' رسائل غير مقروءة' : ' رسالة غير مقروءة');
  }
  function unreadBadge(n) {
    return [h('span', { class: 'badge', 'aria-hidden': 'true' }, NUM.format(n)), h('span', { class: 'sr-only' }, unreadText(n))];
  }
  function alertsText(n) {
    return n === 1 ? 'تنبيه واحد يحتاج متابعة' : n === 2 ? 'تنبيهان يحتاجان متابعة' : NUM.format(n) + (n % 100 >= 3 && n % 100 <= 10 ? ' تنبيهات تحتاج متابعة' : ' تنبيهًا يحتاج متابعة');
  }
  var navMore = document.getElementById('navMore');
  navMore.addEventListener('click', function () {
    sheet({ title: 'المزيد', body: [h('nav', { class: 'more-list', 'aria-label': 'أقسام أخرى' },
      h('a', { href: '#/files', onclick: function () { dlg.close('link'); } }, icon('files'), 'الملفات'),
      h('a', { href: '#/tasks', onclick: function () { dlg.close('link'); } }, icon('list'), 'المهام'),
      h('a', { href: '#/agenda', onclick: function () { dlg.close('link'); } }, icon('calendar'), 'الأجندة'),
      h('button', { type: 'button', onclick: function () { dlg.close('link'); setTimeout(pushSheet, 0); } }, icon('bell'), 'تنبيهات الهاتف'),
      ME.admin ? h('a', { href: '#/trash', onclick: function () { dlg.close('link'); } }, icon('trash'), 'سلة المحذوفات') : null,
      ME.admin ? h('a', { href: API + 'export', download: '', onclick: function () { dlg.close('link'); } }, icon('download'), 'تصدير البيانات (JSON)') : null,
      h('a', { href: '/cdn-cgi/access/logout' }, icon('logout'), 'تسجيل الخروج'))],
      actions: [{ label: 'إغلاق', cls: 'light', value: 'cancel' }] });
  });
  /** One call for Home, Tasks and Conversations; it also refreshes the unread badge. */
  function overview() {
    return api('GET', 'overview').then(function (d) { badgeAt = Date.now(); setUnread(d.unread_total); if (d.agenda) remindOnce(d.agenda.reminders); return d; });
  }

  function searchBox(q) {
    var input = h('input', { type: 'search', name: 'q', value: q || '', placeholder: 'ابحث باسم ملف أو وصفه أو مجلد', 'aria-label': 'بحث', enterkeyhint: 'search', autocomplete: 'off' });
    return h('form', { class: 'search', role: 'search', onsubmit: function (e) {
      e.preventDefault();
      var v = input.value.trim();
      if (v.length < 2) return toast(ERR.short, true);
      go('#/search/' + encodeURIComponent(v));
    } }, icon('search'), input);
  }
  function pageHead(title, sub) {
    return h('div', { class: 'page-head' }, h('h1', null, title), sub ? h('p', { class: 'page-sub' }, sub) : null);
  }
  function skeleton(rows) {
    var out = [];
    for (var i = 0; i < (rows || 3); i++) out.push(h('div', { class: 'sk-row' }, h('span', { class: 'sk sk-ic' }), h('span', { class: 'sk-lines' }, h('span', { class: 'sk sk-l1' }), h('span', { class: 'sk sk-l2' }))));
    return h('div', { class: 'card sk-card', 'aria-hidden': 'true' }, out);
  }
  function loadingView(rows) { render([h('p', { class: 'sr-only', role: 'status' }, 'جارٍ التحميل…'), skeleton(rows)]); }
  function sectionTitle(text, count, link) {
    return h('div', { class: 'section-title' }, h('h2', null, text, count != null ? h('span', { class: 'count-pill' }, NUM.format(count)) : null),
      link ? h('a', { href: link.href }, link.label) : null);
  }
  function rowLink(href, ic, name, meta, extra) {
    return h('li', null, h('a', { class: 'main', href: href }, ic,
      h('span', { class: 'txt' }, h('span', { class: 'name' }, name), meta ? h('span', { class: 'meta' }, meta) : null),
      extra || null, icon('chev')));
  }
  var REL = typeof Intl.RelativeTimeFormat === 'function' ? new Intl.RelativeTimeFormat('ar', { numeric: 'auto' }) : null;
  function ago(iso) {
    var s = (Date.now() - Date.parse(iso)) / 1000;
    if (!REL || isNaN(s)) return date(iso);
    if (s < 60) return 'الآن';
    if (s < 3600) return REL.format(-Math.round(s / 60), 'minute');
    if (s < 86400) return REL.format(-Math.round(s / 3600), 'hour');
    if (s < 7 * 86400) return REL.format(-Math.round(s / 86400), 'day');
    return date(iso);
  }
  function lastLine(c) {
    if (!c.last) return 'لا رسائل خلال آخر ' + NUM.format(ME.chat_retention_days || 7) + ' أيام';
    return [h('bdi', null, person(c.last.author)), ': ', c.last.voice ? 'رسالة صوتية' : c.last.text];
  }

  // ---------------------------------------------------------------- home
  /** Baghdad hour now (UTC+3 all year), for the greeting. */
  function baghdadHour() { return (new Date().getUTCHours() + 3) % 24; }
  function showHome() {
    loadingView(4);
    var mahaBox = h('div', null, skeleton(1));
    overview().then(live(function (d) {
      var unread = d.conversations.filter(function (c) { return c.unread > 0; }).slice(0, 5);
      var tasks = d.tasks.slice(0, 5);
      var today = new Date().toLocaleDateString('ar-IQ', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'Asia/Baghdad' });
      render([
        h('div', { class: 'page-head home-head' }, h('h1', null, (baghdadHour() < 12 ? 'صباح الخير' : 'مساء الخير') + '، ', h('bdi', null, person(ME.email))), h('p', { class: 'page-sub' }, today)),
        h('div', { class: 'stats' },
          h('a', { class: 'stat', href: '#/projects' }, h('b', null, NUM.format(d.projects.length)), h('span', null, 'المشاريع')),
          h('a', { class: 'stat', href: '#/tasks' }, h('b', null, NUM.format(d.tasks.length)), h('span', null, 'المهام المفتوحة')),
          h('a', { class: 'stat' + (d.unread_total ? ' hot' : ''), href: '#/chats' }, h('b', null, NUM.format(d.unread_total)), h('span', null, 'غير المقروءة'))),
        homeAgenda(d.agenda),
        mahaBox,
        sectionTitle('محادثات غير مقروءة', null, { href: '#/chats', label: 'كل المحادثات' }),
        unread.length ? h('ul', { class: 'list' }, unread.map(function (c) {
          return rowLink('#/f/' + c.project_id + '/chat', icon('chat', 'proj-ic'), c.project, lastLine(c), unreadBadge(c.unread));
        })) : h('p', { class: 'empty-inline' }, 'قرأت كل الرسائل.'),
        sectionTitle('مهام مفتوحة', d.tasks.length, d.tasks.length ? { href: '#/tasks', label: 'كل المهام' } : null),
        tasks.length ? h('ul', { class: 'list' }, tasks.map(function (t) {
          return rowLink('#/f/' + t.project_id + '/tasks', icon('list', 'proj-ic'), t.text, t.project + ' · ' + date(t.created_at));
        })) : h('p', { class: 'empty-inline' }, 'لا مهام مفتوحة.'),
        sectionTitle('المشاريع', null, { href: '#/projects', label: 'كل المشاريع' }),
        d.projects.length ? h('ul', { class: 'list' }, d.projects.slice(0, 6).map(projectRow))
          : h('p', { class: 'empty' }, 'لا توجد مشاريع بعد.', h('a', { href: '#/projects' }, ' أنشئ أول مشروع')),
      ]);
    }), live(failView));
    loadMaha(mahaBox);
  }
  function loadMaha(box) {
    api('GET', 'ai').then(function (a) {
      add(clear(box), mahaCard(a));
    }, function () {
      add(clear(box), h('section', { class: 'card maha-card' }, mahaHead(), h('p', { class: 'ai-empty' }, 'تعذر تحميل تقرير ست مها.'),
        h('div', { class: 'maha-foot' }, h('button', { class: 'btn light', type: 'button', onclick: function () { add(clear(box), skeleton(1)); loadMaha(box); } }, 'إعادة المحاولة'))));
    });
  }
  function mahaHead(asTitle) {
    return h('div', { class: 'maha-head' }, h('span', { class: 'maha-avatar', 'aria-hidden': 'true' }, icon('spark')),
      h('span', { class: 'maha-id' }, h(asTitle ? 'h1' : 'b', null, MAHA.name), h('span', null, MAHA.title)),
      h('span', { class: 'ai-tag' }, MAHA.note));
  }
  /** Maha's card on Home: the first lines of today's report (cached, no new AI call) and the alerts count. */
  function mahaCard(a) {
    var daily = a.daily && a.daily.day === a.today ? a.daily : null;
    var lines = daily ? daily.body.split('\n').filter(function (l) { return l.trim() && !/^#/.test(l); }).slice(0, 3)
      .map(function (l) { return l.replace(/^[-*]\s*/, ''); }) : [];
    var urgent = a.alerts.filter(function (x) { return x.level >= 2; }).length;
    return h('section', { class: 'card maha-card', 'aria-label': MAHA.name },
      mahaHead(),
      lines.length ? h('ul', { class: 'maha-lines' }, lines.map(function (l) { return h('li', null, l); }))
        : h('p', { class: 'ai-empty' }, 'لم يُنشأ تقرير اليوم بعد.'),
      h('div', { class: 'maha-foot' },
        urgent ? h('span', { class: 'warn-pill' }, alertsText(urgent)) : h('span', { class: 'ok-pill' }, 'لا تنبيهات عاجلة'),
        h('a', { class: 'btn light', href: '#/ai' }, daily ? 'التقرير كاملًا' : 'فتح صفحة ست مها')));
  }

  // ---------------------------------------------------------------- projects
  function projectRow(p) {
    var meta = p.items ? (p.open ? 'المهام المفتوحة: ' + NUM.format(p.open) + ' من ' + NUM.format(p.items) : 'كل المهام مكتملة') : 'لا مهام بعد';
    return rowLink('#/f/' + p.id, icon('folder', 'proj-ic'), p.name, meta);
  }
  function showProjects() {
    loadingView(3);
    api('GET', 'projects').then(live(function (d) {
      render([
        pageHead('المشاريع'),
        searchBox(''),
        h('button', { class: 'btn block', type: 'button', onclick: newProject }, icon('plus'), 'مشروع جديد'),
        sectionTitle('كل المشاريع', d.projects.length),
        d.projects.length ? h('ul', { class: 'list' }, d.projects.map(projectRow)) : h('p', { class: 'empty' }, 'لا توجد مشاريع بعد. أنشئ أول مشروع.'),
      ]);
    }), live(failView));
  }
  function newProject() {
    ask('مشروع جديد', 'اسم المشروع', '', 'إنشاء').then(function (name) {
      if (!name) return;
      api('POST', 'folders', { name: name, parent_id: null }).then(function (d) { go('#/f/' + d.id); }, function (e) { toast(errText(e), true); });
    });
  }

  // ---------------------------------------------------------------- files, tasks, conversations (all projects)
  function showFiles() {
    loadingView(4);
    Promise.all([api('GET', 'files/recent'), api('GET', 'projects')]).then(live(function (res) {
      var files = res[0].files, projects = res[1].projects;
      render([
        pageHead('الملفات', 'ابحث في ملفات كل المشاريع، أو افتح ملفات مشروع.'),
        searchBox(''),
        filesByIndex(files),
        sectionTitle('ملفات المشاريع', projects.length),
        projects.length ? h('ul', { class: 'list' }, projects.map(function (p) { return rowLink('#/f/' + p.id, icon('folder', 'proj-ic'), p.name, null); }))
          : h('p', { class: 'empty-inline' }, 'لا توجد مشاريع بعد.'),
      ]);
    }), live(failView));
  }

  /** «أحدث الملفات», or the files of one category, the unclassified ones, or those available to Maha. */
  function filesByIndex(files) {
    var pickSel = h('select', { class: 'view-pick', 'aria-label': 'عرض الملفات' },
      h('option', { value: '' }, 'أحدث الملفات'),
      h('option', { value: 'approved' }, 'المتاحة لست مها'),
      h('option', { value: 'none' }, 'غير المصنّفة'),
      CATS.map(function (c) { return h('option', { value: c.key }, c.label); }));
    var box = h('div', null, recentList(files, ''));
    pickSel.addEventListener('change', function () {
      var v = pickSel.value;
      add(clear(box), skeleton(3));
      api('GET', 'files/recent' + (v === 'approved' ? '?approved=1' : v ? '?category=' + encodeURIComponent(v) : '')).then(function (d) {
        add(clear(box), recentList(d.files, v));
      }, function (e) { add(clear(box), h('p', { class: 'empty-inline' }, errText(e))); });
    });
    return h('section', { class: 'by-index' }, h('div', { class: 'section-title' }, h('h2', null, 'الملفات'), pickSel), box);
  }
  function recentList(files, v) {
    if (!files.length) return h('p', { class: 'empty-inline' }, v ? 'لا ملفات هنا.' : 'لم يُرفع أي ملف بعد.');
    return h('ul', { class: 'list' }, files.map(function (f) {
      var meta = (f.category ? catLabel(f.category) + ' · ' : '') + f.project + ' · ' + size(f.size) + ' · ' + ago(f.created_at);
      return h('li', null, h('a', fileLink(f), icon(fileIcon(f.name), 'file-ic'),
        h('span', { class: 'txt' }, h('bdi', { class: 'name' }, f.name), aiMark(f), h('span', { class: 'meta' }, meta), f.description ? h('span', { class: 'meta' }, f.description) : null)),
        h('a', { class: 'icon-btn', href: '#/f/' + f.folder_id, 'aria-label': 'فتح المجلد: ' + (f.path || [f.project]).join(' / ') }, icon('folder')));
    }));
  }

  function showTasks() {
    loadingView(4);
    overview().then(live(function (d) {
      var groups = [], by = {};
      d.tasks.forEach(function (t) {
        if (!by[t.project_id]) { by[t.project_id] = { id: t.project_id, name: t.project, items: [] }; groups.push(by[t.project_id]); }
        by[t.project_id].items.push(t);
      });
      render([
        pageHead('المهام المفتوحة', 'من قوائم مهام كل المشاريع. علّم المهمة عند إنجازها.'),
        groups.length ? groups.map(function (g) {
          return h('section', { class: 'task-group' },
            sectionTitle(g.name, g.items.length, { href: '#/f/' + g.id + '/tasks', label: 'قائمة المشروع' }),
            h('ul', { class: 'list checklist' }, g.items.map(taskRow)));
        }) : h('p', { class: 'empty' }, 'لا مهام مفتوحة.'),
      ]);
    }), live(failView));
  }
  function taskRow(t) {
    var box = h('input', { type: 'checkbox', 'aria-label': 'تمت: ' + t.text });
    var undo = h('button', { class: 'link undo', type: 'button', hidden: true }, 'تراجع');
    var li = h('li', null, h('span', { class: 'tick' }, box),
      h('a', { class: 'main', href: '#/f/' + t.project_id + '/tasks' }, h('span', { class: 'txt' }, h('span', { class: 'name' }, t.text), h('span', { class: 'meta' }, date(t.created_at)))),
      undo);
    var gone = null;
    function set(done) {
      box.disabled = true;
      return api('PATCH', 'checklist/' + t.id, { done: done }).then(function () { box.disabled = false; }, function (e) {
        box.checked = !done; box.disabled = false; toast(errText(e), true); throw e;
      });
    }
    box.addEventListener('change', function () {
      if (!box.checked) return;
      set(true).then(function () {
        li.classList.add('done');
        undo.hidden = false;
        // the row stays for 5 s with «تراجع», then leaves the list
        gone = setTimeout(function () {
          if (!li.isConnected) return;
          var list = li.parentNode;
          li.remove();
          if (list && !list.children.length) list.closest('.task-group').remove();
          if (!app.querySelector('.task-group') && location.hash === '#/tasks') add(app, h('p', { class: 'empty' }, 'لا مهام مفتوحة.'));
        }, 5000);
      }, function () { /* message shown */ });
    });
    undo.addEventListener('click', function () {
      clearTimeout(gone);
      set(false).then(function () { box.checked = false; li.classList.remove('done'); undo.hidden = true; }, function () { box.checked = true; });
    });
    return li;
  }


  function showChats() {
    loadingView(4);
    overview().then(live(function (d) {
      render([
        pageHead('المحادثات', 'محادثة لكل مشروع. الرسائل العادية تُحذف بعد ' + (ME.chat_retention_days || 7) + ' أيام، والمحفوظة (★) تبقى.'),
        d.conversations.length ? h('ul', { class: 'list chats' }, d.conversations.map(function (c) {
          return rowLink('#/f/' + c.project_id + '/chat', icon('chat', 'proj-ic'), c.project, lastLine(c),
            h('span', { class: 'chat-side' }, c.last ? h('span', { class: 'when' }, ago(c.last.created_at)) : null,
              c.unread ? unreadBadge(c.unread) : null));
        })) : h('p', { class: 'empty' }, 'لا توجد مشاريع بعد.'),
      ]);
    }), live(failView));
  }

  // ---------------------------------------------------------------- folder: files and checklist
  var current = null; // { folder, path, folders, files }
  function showFolder(id, tab) {
    if (!(view.folderId === id && current)) render(h('p', { class: 'loading' }, 'جارٍ التحميل…'));
    var projectIdGuess = current && current.folder.id === id ? current.path[0].id : null;
    var draw = live(function (d, c) { current = d; drawFolder(d, c.items, tab); }), failed = live(failView);
    Promise.all([api('GET', 'folders/' + id), projectIdGuess ? api('GET', 'projects/' + projectIdGuess + '/checklist') : null]).then(function (res) {
      var d = res[0];
      var projectId = d.path[0].id;
      return (res[1] && projectId === projectIdGuess ? Promise.resolve(res[1]) : api('GET', 'projects/' + projectId + '/checklist')).then(function (c) {
        draw(d, c);
      });
    }).catch(failed);
  }

  function drawFolder(d, items, tab) {
    var f = d.folder, path = d.path, project = path[0];
    var parent = path.length > 1 ? '#/f/' + path[path.length - 2].id : '#/projects';
    var open = items.filter(function (i) { return !i.done; }).length;
    var crumbs = h('nav', { class: 'crumbs', 'aria-label': 'المسار' }, h('a', { href: '#/projects' }, 'المشاريع'),
      path.slice(0, -1).map(function (p) { return [icon('chev'), h('a', { href: '#/f/' + p.id }, p.name)]; }));
    var head = h('div', { class: 'head' },
      h('a', { class: 'icon-btn back', href: parent, 'aria-label': 'رجوع' }, icon('back')),
      h('h1', null, f.name),
      h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'خيارات المجلد', onclick: function () { folderMenu(f, path); } }, icon('more')));
    var tabs = h('nav', { class: 'tabs', 'aria-label': 'أقسام المشروع' },
      h('a', { href: '#/f/' + f.id, 'aria-current': tab === 'files' ? 'page' : null }, 'الملفات'),
      h('a', { href: '#/f/' + f.id + '/tasks', 'aria-current': tab === 'tasks' ? 'page' : null }, 'المهام',
        h('span', { class: 'count' + (open ? '' : ' zero'), 'aria-label': open + ' غير مكتملة' }, String(open))),
      h('a', { href: '#/f/' + f.id + '/chat', 'aria-current': tab === 'chat' ? 'page' : null }, 'المحادثة'),
      h('a', { href: '#/f/' + f.id + '/ai', 'aria-current': tab === 'ai' ? 'page' : null }, 'ست مها'));
    clear(app);
    app.classList.toggle('chat-mode', tab === 'chat');
    document.body.classList.toggle('in-chat', tab === 'chat');
    add(app, [crumbs, head, tabs, tab === 'tasks' ? drawChecklist(project, items) : tab === 'chat' ? drawChat(project) : tab === 'ai' ? drawProjectAi(project) : drawFiles(d)]);
    view.folderId = f.id;
    view.tab = tab;
    view.items = items;
    announce();
  }

  function drawFiles(d) {
    var f = d.folder;
    if (sel.folderId !== f.id) selReset(f.id);
    Object.keys(sel.ids).forEach(function (k) { if (!d.files.some(function (x) { return String(x.id) === k; })) delete sel.ids[k]; });
    var actions = h('div', { class: 'actions' },
      h('button', { class: 'btn', type: 'button', onclick: function () { pick('pickFiles', f.id); } }, icon('upload'), 'رفع ملفات'),
      h('button', { class: 'btn light', type: 'button', onclick: function () { pick('pickCamera', f.id); } }, icon('camera'), 'التقاط صورة'),
      h('button', { class: 'btn light', type: 'button', onclick: function () { newFolder(f.id); } }, icon('plus'), 'مجلد جديد'),
      d.files.length ? h('button', { class: 'btn light', type: 'button', 'aria-pressed': sel.on ? 'true' : 'false', onclick: function () { if (sel.on) selReset(f.id); else sel.on = true; redrawFiles(); } },
        icon('list'), sel.on ? 'إنهاء التحديد' : 'تحديد ملفات') : null);
    var rows = [];
    d.folders.forEach(function (sf) {
      rows.push(h('li', null,
        h('a', { class: 'main', href: '#/f/' + sf.id }, icon('folder', 'folder-ic'), h('span', { class: 'txt' }, h('span', { class: 'name' }, sf.name)), icon('chev'))));
    });
    d.files.forEach(function (file) {
      var meta = (file.category ? catLabel(file.category) + ' · ' : '') + size(file.size) + ' · ' + date(file.created_at) + ' · ' + person(file.created_by);
      var txt = h('span', { class: 'txt' }, h('bdi', { class: 'name' }, file.name), aiMark(file), h('span', { class: 'meta' }, meta));
      var li;
      if (sel.on) {
        var cb = h('input', { type: 'checkbox', checked: sel.ids[file.id] ? true : null, 'aria-label': 'تحديد ' + file.name, onchange: function () {
          if (cb.checked) sel.ids[file.id] = file; else delete sel.ids[file.id];
          li.classList.toggle('picked', cb.checked);
          selCount();
        } });
        li = h('li', { class: 'selectable' + (sel.ids[file.id] ? ' picked' : '') }, h('label', { class: 'tick' }, cb),
          h('span', { class: 'main', onclick: function () { cb.checked = !cb.checked; cb.dispatchEvent(new Event('change')); } }, icon(fileIcon(file.name), 'file-ic'), txt));
      } else {
        li = h('li', { class: 'selectable' }, h('a', fileLink(file), icon(fileIcon(file.name), 'file-ic'), txt),
          h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'خيارات الملف ' + file.name, onclick: function () { fileMenu(file, f.id); } }, icon('more')));
        longPress(li, function () { sel.on = true; sel.ids[file.id] = file; redrawFiles(); });
      }
      rows.push(li);
    });
    return h('div', { class: 'files-pane' }, actions,
      h('p', { class: 'drop-hint' }, 'على الحاسوب: يمكنك أيضًا سحب الملفات وإفلاتها هنا.'),
      d.files.length > 1 && !sel.on ? h('p', { class: 'touch-hint' }, 'لتحديد عدة ملفات: اضغط مطوّلًا على أحدها.') : null,
      rows.length ? h('ul', { class: 'list' }, rows) : h('p', { class: 'empty' }, 'المجلد فارغ. ابدأ برفع الملفات أو أنشئ مجلدًا.'),
      sel.on ? selBar(d) : null);
  }
  function redrawFiles() { if (current && view.tab === 'files') drawFolder(current, view.items || [], 'files'); }

  function refresh() { if (view.folderId && view.tab !== 'chat') showFolder(view.folderId, view.tab); }

  function newFolder(parentId) {
    ask('مجلد جديد', 'اسم المجلد', '', 'إنشاء').then(function (name) {
      if (!name) return;
      api('POST', 'folders', { name: name, parent_id: parentId }).then(function () { toast('أُنشئ المجلد'); refresh(); }, function (e) { toast(errText(e), true); });
    });
  }

  function folderMenu(f, path) {
    var isProject = path.length === 1;
    var acts = [{ label: isProject ? 'إعادة تسمية المشروع' : 'إعادة تسمية المجلد', cls: 'light', value: 'rename' }];
    if (!isProject) acts.push({ label: 'نقل المجلد', cls: 'light', value: 'move' });
    if (!isProject || ME.admin) acts.push({ label: isProject ? 'حذف المشروع' : 'حذف المجلد', cls: 'danger', value: 'delete' });
    acts.push({ label: 'إغلاق', cls: 'light', value: '' });
    sheet({ title: f.name, body: [isProject && !ME.admin ? h('p', { class: 'sheet-note' }, 'حذف المشروع متاح للمدير فقط.') : null], actions: acts }).then(function (v) {
      if (v === 'rename') {
        ask('إعادة تسمية', 'الاسم الجديد', f.name, 'حفظ').then(function (name) {
          if (!name || name === f.name) return;
          api('PATCH', 'folders/' + f.id, { name: name }).then(function () { toast('تم تغيير الاسم'); refresh(); }, function (e) { toast(errText(e), true); });
        });
      } else if (v === 'move') moveFolder(f, path);
      else if (v === 'delete') {
        if (!confirm('حذف «' + f.name + '»؟ يجب أن يكون فارغًا.' + (isProject ? ' ستُحذف قائمة مهامه ومحادثته أيضًا.' : ''))) return;
        api('DELETE', 'folders/' + f.id).then(function () {
          toast('تم الحذف');
          current = null;
          go(path.length > 1 ? '#/f/' + path[path.length - 2].id : '#/projects');
        }, function (e) { toast(errText(e), true); });
      }
    });
  }

  /** A file row opens a preview when the browser can show the file, otherwise it downloads it. */
  function fileLink(file) {
    var kind = previewKind(file.name);
    if (kind === 'pdf') return { class: 'main', href: viewUrl(file), target: '_blank', rel: 'noopener' };
    if (kind) return { class: 'main', href: viewUrl(file), onclick: function (e) { e.preventDefault(); preview(file); } };
    return { class: 'main', href: API + 'files/' + file.id, download: file.name };
  }

  function fileMenu(file, folderId) {
    var kind = previewKind(file.name);
    sheet({
      title: file.name,
      body: [h('p', { class: 'sheet-note' }, size(file.size) + ' · رُفع ' + date(file.created_at) + ' بواسطة ' + person(file.created_by)),
        h('p', { class: 'sheet-note' }, (file.category ? 'التصنيف: ' + catLabel(file.category) : 'غير مصنّف') + (file.description ? ' · ' + file.description : '') + (file.ai_ok ? ' · متاح لست مها' : ''))],
      actions: [
        kind === 'pdf' ? { label: 'عرض', href: viewUrl(file), target: '_blank' } : kind ? { label: 'عرض', value: 'view' } : null,
        { label: 'تنزيل', cls: kind ? 'light' : '', href: API + 'files/' + file.id, download: true },
        { label: 'بطاقة الملف (التصنيف، ست مها)', cls: 'light', value: 'card' },
        { label: 'إعادة تسمية', cls: 'light', value: 'rename' },
        { label: 'نقل إلى مجلد آخر', cls: 'light', value: 'move' },
        { label: 'نسخ إلى مجلد', cls: 'light', value: 'copy' },
        { label: 'حذف', cls: 'danger', value: 'delete' },
        { label: 'إغلاق', cls: 'light', value: '' },
      ],
    }).then(function (v) {
      if (v === 'rename') {
        ask('إعادة تسمية', 'الاسم الجديد', file.name, 'حفظ', false, true).then(function (name) {
          if (!name || name === file.name) return;
          api('PATCH', 'files/' + file.id, { name: name }).then(function () { toast('تم تغيير الاسم'); refresh(); }, function (e) { toast(errText(e), true); });
        });
      } else if (v === 'view') preview(file);
      else if (v === 'move') moveFiles([file], folderId);
      else if (v === 'copy') copyFiles([file], folderId);
      else if (v === 'card') fileCard([file]);
      else if (v === 'delete') {
        if (!confirm('حذف «' + file.name + '»؟ سيُنقل إلى سلة المحذوفات، ويستطيع المدير استعادته.')) return;
        api('DELETE', 'files/' + file.id).then(function () { toast('نُقل الملف إلى سلة المحذوفات'); refresh(); }, function (e) { toast(errText(e), true); });
      }
    });
  }

  // ---------------------------------------------------------------- file card, selection, move, copy (V2 Phase 2)
  var CAT = {}, CATS = []; // document categories, from /me
  function catLabel(k) { return (k && CAT[k]) || ''; }
  /** A small mark on files staff made available to Maha. */
  function aiMark(file) {
    return file.ai_ok ? h('span', { class: 'ai-mark', title: 'ملف معتمد — متاح لست مها' }, icon('spark'), h('span', { class: 'sr-only' }, 'متاح لست مها')) : null;
  }
  function chunks(list, n) { var out = []; for (var i = 0; i < list.length; i += n) out.push(list.slice(i, i + n)); return out; }
  /** Runs fn on each item one after the other; resolves to the results. */
  function seq(list, fn) {
    return list.reduce(function (p, x, i) { return p.then(function (acc) { return fn(x, i).then(function (r) { acc.push(r); return acc; }); }); }, Promise.resolve([]));
  }

  var sel = { folderId: null, on: false, ids: {} };
  function selReset(folderId) { sel.folderId = folderId; sel.on = false; sel.ids = {}; }
  function selected() { return Object.keys(sel.ids).map(function (k) { return sel.ids[k]; }); }
  function selCount() {
    var n = selected().length, el = document.getElementById('selCount');
    if (el) el.textContent = n ? 'المحدد: ' + NUM.format(n) : 'لم يُحدد شيء';
    document.querySelectorAll('.sel-bar .need').forEach(function (b) { b.disabled = !n; });
  }
  function selBar(d) {
    var bar = h('div', { class: 'sel-bar', role: 'region', 'aria-label': 'إجراءات الملفات المحددة' },
      h('div', { class: 'sel-top' }, h('span', { id: 'selCount', 'aria-live': 'polite' }),
        h('button', { class: 'link', type: 'button', onclick: function () { d.files.forEach(function (x) { sel.ids[x.id] = x; }); redrawFiles(); } }, 'تحديد الكل'),
        h('button', { class: 'link', type: 'button', onclick: function () { selReset(d.folder.id); redrawFiles(); } }, 'إلغاء')),
      h('div', { class: 'sel-acts' },
        h('button', { class: 'btn light need', type: 'button', onclick: function () { moveFiles(selected(), d.folder.id); } }, 'نقل'),
        h('button', { class: 'btn light need', type: 'button', onclick: function () { copyFiles(selected(), d.folder.id); } }, 'نسخ'),
        h('button', { class: 'btn light need', type: 'button', onclick: function () { fileCard(selected()); } }, 'تصنيف'),
        h('button', { class: 'btn danger need', type: 'button', onclick: function () { trashFiles(selected()); } }, 'حذف')));
    setTimeout(selCount, 0);
    return bar;
  }
  /** Touch: holding a file row for a moment starts selecting. */
  function longPress(el, fn) {
    var t = null, x0 = 0, y0 = 0;
    function stop() { if (t) { clearTimeout(t); t = null; } }
    el.addEventListener('pointerdown', function (e) {
      if (e.pointerType === 'mouse') return;
      x0 = e.clientX; y0 = e.clientY;
      stop();
      t = setTimeout(function () { t = null; if (navigator.vibrate) navigator.vibrate(15); fn(); }, 550);
    });
    el.addEventListener('pointermove', function (e) { if (t && (Math.abs(e.clientX - x0) > 10 || Math.abs(e.clientY - y0) > 10)) stop(); });
    ['pointerup', 'pointercancel', 'pointerleave'].forEach(function (ev) { el.addEventListener(ev, stop); });
    // phones open their own menu on a long press of a link; the selection replaces it
    el.addEventListener('contextmenu', function (e) { if (matchMedia('(pointer: coarse)').matches) e.preventDefault(); });
  }

  /** Arabic search form: no tashkeel or tatweel, أ إ آ → ا, ة → ه, ى → ي, lower-case Latin. */
  function normal(s) {
    return String(s || '').replace(/[ً-ٰٟـ]/g, '').replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي').toLowerCase().trim();
  }
  /** Chooses a destination folder; resolves to its id, or null. */
  function pickFolder(title, opts) {
    return api('GET', 'folders-tree').then(function (d) {
      var q = h('input', { type: 'search', placeholder: 'ابحث عن مشروع أو مجلد…', 'aria-label': 'بحث في المجلدات', autocomplete: 'off', enterkeyhint: 'search' });
      var items = d.folders.filter(function (x) { return !opts.exclude || (x.ids || [x.id]).indexOf(opts.exclude) < 0; }).map(function (x) {
        var r = h('input', { type: 'radio', name: 'dest', value: String(x.id), required: true });
        var li = h('li', null, h('label', { class: 'pick-row' }, r, h('span', { class: 'txt' },
          h('span', { class: 'name' }, x.path[x.path.length - 1] + (x.id === opts.current ? ' (الحالي)' : '')),
          h('span', { class: 'meta' }, x.path.length > 1 ? x.path.slice(0, -1).join(' / ') : 'مشروع'))));
        li.dataset.k = normal(x.path.join(' '));
        return li;
      });
      var list = h('ul', { class: 'pick-list' }, items);
      q.addEventListener('input', function () {
        var k = normal(q.value);
        items.forEach(function (li) { li.hidden = !!k && li.dataset.k.indexOf(k) < 0; });
      });
      return sheet({ title: title, body: [q, list], noFocus: true, actions: [{ label: opts.ok || 'اختيار', value: 'ok', submit: true }, { label: 'إلغاء', cls: 'light', value: 'cancel' }] }).then(function (v) {
        var c = list.querySelector('input:checked');
        return v === 'ok' && c ? +c.value : null;
      });
    });
  }
  /** Same names in the destination: resolves to 'keep_both', 'skip' or null (cancel). */
  function askConflict(names) {
    var shown = names.slice(0, 5);
    return sheet({ title: names.length === 1 ? 'يوجد عنصر بالاسم نفسه' : 'توجد ملفات بالأسماء نفسها',
      body: [h('p', { class: 'sheet-note' }, 'في الوجهة ' + (names.length === 1 ? 'عنصر باسم:' : 'ملفات بهذه الأسماء:')),
        h('ul', { class: 'name-list' }, shown.map(function (n) { return h('li', null, h('bdi', null, n)); })),
        names.length > shown.length ? h('p', { class: 'sheet-note' }, 'و' + NUM.format(names.length - shown.length) + ' غيرها.') : null,
        h('p', { class: 'sheet-note' }, 'لا يُستبدل أي شيء. «الاحتفاظ بالاثنين» يضيف رقمًا إلى اسم ما تنقله أو تنسخه.')],
      actions: [{ label: 'الاحتفاظ بالاثنين', value: 'keep_both' }, { label: 'تخطي المكرر', cls: 'light', value: 'skip' }, { label: 'إلغاء', cls: 'light', value: '' }] })
      .then(function (v) { return v === 'keep_both' || v === 'skip' ? v : null; });
  }
  var CANCEL = 'cancelled';
  /** Runs fn(onConflict) and, on a name clash, asks once and runs it again with the answer
   *  (state keeps the answer for the rest of the operation). */
  function withConflict(fn, state) {
    return fn(state.choice || null).catch(function (e) {
      if (e.code !== 'exists' || !e.data || !e.data.conflicts || state.choice) throw e;
      return askConflict(e.data.conflicts).then(function (c) {
        if (!c) throw fail(CANCEL);
        state.choice = c;
        return fn(c);
      });
    });
  }
  function finished(msg) { selReset(sel.folderId); toast(msg); refresh(); }
  /** A batch stopped part way (an error, or the clash question cancelled): say how far it got and
   *  show the folder as it now is. */
  function partial(e, label, n) {
    if (!n) { oops(e); return; }
    selReset(sel.folderId);
    toast(countLine(label, n) + (e && e.code !== CANCEL ? '. توقفت العملية: ' + errText(e) : '. أُلغي الباقي.'), e && e.code !== CANCEL);
    refresh();
  }
  function oops(e) { if (e && e.code !== CANCEL) toast(errText(e), true); }
  /** After a verbal noun («نقل ملفين»): genitive forms. */
  function filesWord(n) { return n === 1 ? 'ملف واحد' : n === 2 ? 'ملفين' : NUM.format(n) + (n % 100 >= 3 && n % 100 <= 10 ? ' ملفات' : ' ملفًا'); }
  /** «الملفات المنقولة: ٣» — a count that needs no grammatical agreement. */
  function countLine(label, n, skipped) { return label + ': ' + NUM.format(n) + (skipped ? '، المتخطاة: ' + NUM.format(skipped) : ''); }

  function moveFiles(files, folderId) {
    pickFolder(files.length === 1 ? 'نقل «' + files[0].name + '» إلى' : 'نقل ' + filesWord(files.length) + ' إلى', { current: folderId, ok: 'نقل هنا' }).then(function (dest) {
      if (!dest || dest === folderId) return;
      var state = {}, moved = 0, skipped = 0;
      return seq(chunks(files.map(function (x) { return x.id; }), 25), function (ids) {
        return withConflict(function (c) { return api('POST', 'files/move', { ids: ids, folder_id: dest, on_conflict: c || undefined }); }, state)
          .then(function (r) { moved += r.moved; skipped += r.skipped; });
      }).then(function () {
        finished(moved ? (moved === 1 && !skipped ? 'نُقل الملف' : countLine('الملفات المنقولة', moved, skipped)) : 'لم يُنقل أي ملف.');
      }, function (e) { partial(e, 'الملفات المنقولة', moved); });
    }).catch(oops);
  }
  function copyFiles(files, folderId) {
    pickFolder(files.length === 1 ? 'نسخ «' + files[0].name + '» إلى' : 'نسخ ' + filesWord(files.length) + ' إلى', { current: folderId, ok: 'نسخ هنا' }).then(function (dest) {
      if (!dest) return;
      var state = {}, copied = 0, skipped = 0;
      // one file per request, like uploads: a dropped connection loses at most the one in progress
      return seq(files, function (file, i) {
        if (files.length > 1) toast('جارٍ النسخ: ' + NUM.format(i + 1) + ' من ' + NUM.format(files.length));
        return withConflict(function (c) { return api('POST', 'files/' + file.id + '/copy', { folder_id: dest, on_conflict: c || undefined }); }, state)
          .then(function (r) { if (r.skipped) skipped++; else copied++; });
      }).catch(function (e) { partial(e, 'الملفات المنسوخة', copied); return 'stop'; }).then(function (stop) {
        if (stop === 'stop') return;
        finished(copied ? (copied === 1 && !skipped ? 'نُسخ الملف' : countLine('الملفات المنسوخة', copied, skipped)) + '. النسخ غير متاحة لست مها حتى تعتمدها.' : 'لم يُنسخ أي ملف.');
      });
    }).catch(oops);
  }
  function trashFiles(files) {
    if (!confirm('حذف ' + (files.length === 1 ? '«' + files[0].name + '»' : filesWord(files.length)) + '؟ ستُنقل إلى سلة المحذوفات، ويستطيع المدير استعادتها.')) return;
    seq(files, function (file) { return api('DELETE', 'files/' + file.id); }).then(function () { finished('نُقلت إلى سلة المحذوفات'); }, function (e) { toast(errText(e), true); refresh(); });
  }

  /** The index card fields for one file, several files, or a batch being uploaded (opts.upload):
   *  category, short description, «ملف معتمد — متاح لست مها». read() gives only what was set. */
  function cardFields(files, opts) {
    var one = files && files.length === 1 ? files[0] : null;
    var many = !one && !opts.upload;
    var cat = h('select', { name: 'category' },
      many ? h('option', { value: '' }, 'دون تغيير') : null,
      opts.upload ? h('option', { value: 'auto' }, 'حسب اسم كل ملف') : null,
      h('option', { value: 'none' }, 'غير مصنّف'),
      CATS.map(function (c) { return h('option', { value: c.key }, c.label); }));
    var hint = null;
    if (one) {
      cat.value = one.category || one.suggested || 'none';
      if (!one.category && one.suggested) hint = h('p', { class: 'field-hint' }, 'مقترح من اسم الملف. غيّره إن لم يكن مناسبًا.');
    } else if (opts.upload) {
      var ic = opts.index && opts.index.category;
      cat.value = ic === undefined || !opts.index ? 'auto' : ic === null ? 'none' : ic;
    }
    var desc = h('textarea', { name: 'description', maxlength: '300', rows: '2', placeholder: many ? 'دون تغيير' : 'مثال: العرض النهائي بعد التفاوض' });
    if (one) desc.value = one.description || '';
    else if (opts.upload && opts.index) desc.value = opts.index.description || '';
    var aiBox = null, aiSel = null;
    if (many) aiSel = h('select', { name: 'ai' }, h('option', { value: '' }, 'دون تغيير'), h('option', { value: '1' }, 'ملف معتمد — متاح لست مها'), h('option', { value: '0' }, 'غير متاح لست مها'));
    else aiBox = h('input', { type: 'checkbox', name: 'ai', checked: (one ? one.ai_ok : opts.index && opts.index.ai_ok) ? true : null });
    var body = [
      h('label', null, 'التصنيف', cat), hint,
      h('label', null, 'وصف قصير (اختياري)', desc),
      many ? h('label', null, 'ست مها', aiSel) : h('label', { class: 'check-row' }, aiBox, h('span', null, 'ملف معتمد — متاح لست مها')),
      h('p', { class: 'sheet-note' }, 'لا تقرأ ست مها محتوى الملفات: ترى من الملف المعتمد اسمه وتصنيفه ووصفه فقط. الملفات غير المعتمدة لا تصل إليها، ويمكنك تغيير ذلك في أي وقت؛ إلغاء الاعتماد يحذف تقاريرها المحفوظة التي قد تذكره. الاعتماد لا يضيف شيئًا إلى ذاكرة الشركة.'),
    ];
    function read() {
      var out = {};
      if (cat.value === 'none') out.category = null;
      else if (cat.value && cat.value !== 'auto') out.category = cat.value;
      var t = desc.value.trim();
      if (!many || t) out.description = t;
      if (aiBox) out.ai_ok = aiBox.checked;
      else if (aiSel.value) out.ai_ok = aiSel.value === '1';
      return out;
    }
    return { body: body, read: read };
  }
  function fileCard(files) {
    if (!files.length) return;
    var c = cardFields(files, {});
    sheet({ title: files.length === 1 ? 'بطاقة «' + files[0].name + '»' : 'تصنيف ' + filesWord(files.length), body: c.body,
      actions: [{ label: 'حفظ', value: 'ok', submit: true }, { label: 'إلغاء', cls: 'light', value: '' }] }).then(function (v) {
      if (v !== 'ok') return;
      var b = c.read();
      if (!Object.keys(b).length) return;
      var p = files.length === 1 ? api('PATCH', 'files/' + files[0].id, b)
        : seq(chunks(files.map(function (x) { return x.id; }), 25), function (ids) { return api('POST', 'files/index', Object.assign({ ids: ids }, b)); });
      return p.then(function () { finished(files.length === 1 ? 'حُفظت بطاقة الملف' : 'حُفظ التصنيف'); });
    }).catch(oops);
  }

  function moveFolder(f, path) {
    pickFolder('نقل المجلد «' + f.name + '» إلى', { exclude: f.id, current: path.length > 1 ? path[path.length - 2].id : null, ok: 'نقل هنا' }).then(function (dest) {
      if (!dest) return;
      return withConflict(function (c) { return api('POST', 'folders/' + f.id + '/move', { parent_id: dest, on_conflict: c || undefined }); }, {})
        .then(function (r) { toast(r.moved ? 'نُقل المجلد' : 'لم يُنقل المجلد.'); current = null; refresh(); });
    }).catch(oops);
  }

  // ---------------------------------------------------------------- checklist
  function drawChecklist(project, items) {
    var input = h('input', { type: 'text', name: 'text', maxlength: '500', placeholder: 'أضف مهمة أو تعليمات…', 'aria-label': 'نص المهمة', autocomplete: 'off', enterkeyhint: 'send' });
    var form = h('form', { class: 'add-item', onsubmit: function (e) {
      e.preventDefault();
      var t = input.value.trim();
      if (!t) return input.focus();
      var btn = form.querySelector('button');
      btn.disabled = true;
      api('POST', 'projects/' + project.id + '/checklist', { text: t }).then(function () {
        input.value = '';
        view.focusAdd = true; // keep the keyboard open to add the next one
        refresh();
      }, function (e2) { toast(errText(e2), true); }).then(function () { btn.disabled = false; });
    } }, input, h('button', { class: 'btn', type: 'submit' }, 'إضافة'));
    var open = items.filter(function (i) { return !i.done; });
    var done = items.filter(function (i) { return i.done; });
    function row(it) {
      var cb = h('input', { type: 'checkbox', checked: !!it.done, onchange: function () {
        cb.disabled = true;
        api('PATCH', 'checklist/' + it.id, { done: cb.checked }).then(refresh, function (e) { cb.checked = !cb.checked; cb.disabled = false; toast(errText(e), true); });
      } });
      return h('li', { class: it.done ? 'done' : null },
        h('label', { class: 'check' }, cb, h('span', null, it.text)),
        h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'تعديل المهمة', onclick: function () { editItem(it); } }, icon('edit')));
    }
    if (view.focusAdd) { view.focusAdd = false; setTimeout(function () { input.focus(); }, 0); }
    return h('div', null, form,
      open.length ? h('ul', { class: 'list' }, open.map(row)) : h('p', { class: 'empty' }, items.length ? 'كل المهام مكتملة.' : 'لا توجد مهام بعد. أضف أول مهمة.'),
      done.length ? h('details', { class: 'done-list', open: view.doneOpen ? true : null, ontoggle: function (e) { view.doneOpen = e.target.open; } },
        h('summary', null, 'المكتملة (' + done.length + ')'), h('ul', { class: 'list' }, done.map(row))) : null);
  }

  function editItem(it) {
    var field = h('textarea', { name: 'v', maxlength: '500' });
    field.value = it.text;
    sheet({ title: 'تعديل المهمة', body: [h('label', null, 'النص', field), h('p', { class: 'sheet-note' }, 'آخر تعديل ' + date(it.updated_at) + ' بواسطة ' + person(it.updated_by))],
      actions: [{ label: 'حفظ', value: 'ok', submit: true }, { label: 'حذف المهمة', cls: 'danger', value: 'delete' }, { label: 'إلغاء', cls: 'light', value: '' }] }).then(function (v) {
      if (v === 'ok') {
        var t = field.value.trim();
        if (!t || t === it.text) return;
        api('PATCH', 'checklist/' + it.id, { text: t }).then(refresh, function (e) { toast(errText(e), true); });
      } else if (v === 'delete') {
        if (!confirm('حذف هذه المهمة؟')) return;
        api('DELETE', 'checklist/' + it.id).then(function () { toast('حُذفت المهمة'); refresh(); }, function (e) { toast(errText(e), true); });
      }
    });
  }

  // ---------------------------------------------------------------- preview (no copies, no outside viewers)
  // PDFs open in the browser's own viewer in a new tab; images and videos open in a full-screen viewer here.
  // Both read the same private address with ?view=1 (the Worker sends it "inline"); nothing loads until asked.
  function previewKind(name) {
    if (/\.pdf$/i.test(name)) return 'pdf';
    if (/\.(jpe?g|png|webp|gif|heic|heif)$/i.test(name)) return 'image';
    if (/\.(mp4|m4v|mov|webm)$/i.test(name)) return 'video';
    return null;
  }
  function viewUrl(file) { return API + 'files/' + file.id + '?view=1'; }

  var viewer = null;
  function preview(file) {
    var kind = previewKind(file.name);
    if (kind === 'pdf') { window.open(viewUrl(file), '_blank', 'noopener'); return; }
    if (!viewer) {
      viewer = h('dialog', { class: 'viewer', 'aria-label': 'معاينة الملف' });
      viewer.addEventListener('close', function () { clear(viewer); }); // stops a playing video and frees memory
      viewer.addEventListener('click', function (e) { if (e.target === viewer) viewer.close(); });
      document.body.appendChild(viewer);
    }
    var note = h('p', { class: 'viewer-note', hidden: true }, 'لا يستطيع هذا المتصفح عرض الملف. نزّله لفتحه.');
    function failed() { media.hidden = true; note.hidden = false; }
    var media = kind === 'image'
      ? h('img', { src: viewUrl(file), alt: file.name, decoding: 'async', onerror: failed })
      : h('video', { src: viewUrl(file), controls: true, playsinline: true, preload: 'metadata', onerror: failed });
    clear(viewer);
    add(viewer, [
      h('div', { class: 'viewer-bar' },
        h('bdi', { class: 'viewer-name' }, file.name),
        h('a', { class: 'btn light', href: API + 'files/' + file.id, download: file.name }, 'تنزيل'),
        h('button', { class: 'btn', type: 'button', onclick: function () { viewer.close(); } }, 'إغلاق')),
      h('div', { class: 'viewer-body' }, media, note),
    ]);
    viewer.showModal();
  }

  // ---------------------------------------------------------------- chat (one per project)
  // Updates by polling for changes only (?after=<cursor>): every 3 s while people are active,
  // slower when quiet, and not at all while the chat is closed or the phone/tab is in the background.
  var chat = null;
  var CHAT_POLL = { active: 3000, quiet: 8000, idle: 20000 };

  function stopChat() {
    cancelRecording();
    stopPlayback();
    if (!chat) return;
    clearTimeout(chat.timer);
    if (chat.readTimer) { clearTimeout(chat.readTimer); chat.readTimer = null; sendRead(chat); }
    chat.stopped = true;
    chat = null;
  }
  function newCid() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    return 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 12);
  }
  var TIME = { hour: 'numeric', minute: '2-digit' };
  function clock(iso) { try { return new Date(iso).toLocaleTimeString('ar-IQ', TIME); } catch (e) { return ''; } }
  function dayKey(iso) { var d = new Date(iso); return d.getFullYear() + '-' + d.getMonth() + '-' + d.getDate(); }
  function dayLabel(iso) {
    var d = new Date(iso), t = new Date(), y = new Date(Date.now() - 864e5);
    if (dayKey(iso) === dayKey(t.toISOString())) return 'اليوم';
    if (dayKey(iso) === dayKey(y.toISOString())) return 'أمس';
    return d.toLocaleDateString('ar-IQ', { weekday: 'long', day: 'numeric', month: 'long' });
  }
  function nearBottom() { return window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 160; }
  function toBottom() { window.scrollTo(0, document.documentElement.scrollHeight); }

  function drawChat(project) {
    var days = ME.chat_retention_days || 7;
    var c = chat = { pid: project.id, cursor: null, msgs: {}, pending: [], last: Date.now(), fails: 0, more: false, timer: 0 };
    var draftKey = 'ab-ws-draft-' + project.id;
    c.list = h('div', { class: 'msgs', role: 'log', 'aria-label': 'رسائل المشروع' }, h('p', { class: 'loading' }, 'جارٍ التحميل…'));
    c.older = h('button', { class: 'link older', type: 'button', hidden: true, onclick: loadOlder }, 'عرض الرسائل الأقدم');
    c.status = h('p', { class: 'chat-status', role: 'status', hidden: true });
    c.pill = h('button', { class: 'new-pill', type: 'button', hidden: true, onclick: function () { c.pill.hidden = true; toBottom(); } }, 'رسائل جديدة ↓');
    var ta = c.input = h('textarea', { rows: '1', maxlength: '2000', placeholder: 'اكتب رسالة…', 'aria-label': 'نص الرسالة', dir: 'auto' });
    try { ta.value = localStorage.getItem(draftKey) || ''; } catch (e) { /* private mode */ }
    function grow() { ta.style.height = 'auto'; ta.style.height = Math.min(ta.scrollHeight + 2, 150) + 'px'; }
    ta.addEventListener('input', function () {
      grow();
      syncButtons();
      c.last = Date.now();
      try { if (ta.value) localStorage.setItem(draftKey, ta.value); else localStorage.removeItem(draftKey); } catch (e) { /* full */ }
    });
    var desktop = window.matchMedia && matchMedia('(hover: hover) and (pointer: fine)').matches;
    ta.addEventListener('keydown', function (e) {
      // on a computer Enter sends (Shift+Enter = new line); on phones Enter is a new line and the button sends
      if (desktop && e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); form.requestSubmit ? form.requestSubmit() : submit(e); }
    });
    ta.addEventListener('focus', function () { setTimeout(function () { if (nearBottom()) toBottom(); }, 300); });
    function submit(e) {
      if (e) e.preventDefault();
      var text = ta.value.trim();
      if (!text) { ta.focus(); return; }
      ta.value = '';
      grow();
      syncButtons();
      try { localStorage.removeItem(draftKey); } catch (e2) { /* ignore */ }
      var p = { cid: newCid(), text: text, author: ME.email, created_at: new Date().toISOString(), pending: true };
      c.pending.push(p);
      c.last = Date.now();
      renderMsgs(true);
      sendPending(p);
      ta.focus();
    }
    // voice: the microphone button takes the send button's place while the text box is empty
    var canVoice = !!voiceType();
    var sendBtn = h('button', { class: 'btn send', type: 'submit', 'aria-label': 'إرسال' }, icon('send'));
    var micBtn = h('button', { class: 'btn round mic', type: 'button', 'aria-label': 'تسجيل رسالة صوتية', onclick: function () { startRecording(c); } }, icon('mic'));
    function syncButtons() {
      var typed = !!ta.value.trim();
      sendBtn.hidden = canVoice && !typed;
      micBtn.hidden = !canVoice || typed;
    }
    c.composerParts = [ta, sendBtn, micBtn];
    c.syncButtons = syncButtons;
    c.recBar = recordBar(c);
    var form = c.form = h('form', { class: 'composer', onsubmit: submit }, c.pill, c.recBar, ta, sendBtn, micBtn);
    syncButtons();
    setTimeout(grow, 0);

    var note = h('p', { class: 'chat-note' }, 'تُحذف الرسائل العادية تلقائيًا بعد ' + days + ' أيام. اضغط النجمة ☆ على رسالة مهمة لحفظها بشكل دائم.');
    var savedBtn = h('button', { class: 'btn light saved-btn', type: 'button', onclick: function () { showSaved(c); } }, icon('star-on', 'star-ic'), 'الرسائل المحفوظة');

    api('GET', 'projects/' + project.id + '/chat').then(function (d) {
      if (c.stopped) return;
      d.items.forEach(function (m) { c.msgs[m.id] = m; });
      c.cursor = d.cursor || 0;
      c.more = d.more;
      renderMsgs(true);
      toBottom();
      schedule(c);
    }, function (e) {
      if (c.stopped) return;
      clear(c.list);
      add(c.list, h('p', { class: 'banner' }, errText(e)));
    });

    return h('div', { class: 'chat' }, h('div', { class: 'chat-head' }, note, savedBtn), c.older, c.list, c.status, form);

    function loadOlder() {
      var ids = Object.keys(c.msgs).map(Number);
      if (!ids.length) return;
      c.older.disabled = true;
      var h0 = document.documentElement.scrollHeight, y0 = window.scrollY;
      api('GET', 'projects/' + project.id + '/chat?before=' + Math.min.apply(null, ids)).then(function (d) {
        d.items.forEach(function (m) { c.msgs[m.id] = m; });
        c.more = d.more;
        renderMsgs(false);
        window.scrollTo(0, y0 + document.documentElement.scrollHeight - h0); // stay on the same message
      }, function (e) { toast(errText(e), true); }).then(function () { c.older.disabled = false; });
    }
  }

  function sendPending(p) {
    var c = chat;
    if (!c || p.sending) return; // never two sends of the same message at once
    p.failed = false;
    p.sending = true;
    var req = p.voice
      ? api('POST', 'projects/' + c.pid + '/chat/voice?cid=' + encodeURIComponent(p.cid) + '&ms=' + p.audio_ms, p.blob)
      : api('POST', 'projects/' + c.pid + '/chat', { text: p.text, cid: p.cid });
    req.then(function (d) {
      var i = c.pending.indexOf(p);
      if (i >= 0) c.pending.splice(i, 1); // (it may have been discarded while this send was on its way)
      c.msgs[d.item.id] = d.item;
      if (chat === c) renderMsgs(true);
    }, function (e) {
      p.sending = false;
      p.failed = true;
      // a recording the server refused will not pass on a retry: say why, and offer only to delete it
      p.fatal = /^voice_|^empty$/.test(e.code || '');
      p.error = e.code === 'session' ? ERR.session : p.fatal ? errText(e) : 'لم تُرسل. اضغط لإعادة المحاولة.';
      if (chat === c) renderMsgs(false);
    });
  }
  window.addEventListener('online', function () {
    if (!chat) return;
    chat.pending.filter(function (p) { return p.failed && !p.fatal; }).forEach(sendPending);
    renderMsgs(false); // shows them as sending (no retry or delete button while on their way)
    poll(chat);
  });

  function schedule(c) {
    clearTimeout(c.timer);
    if (c.stopped || document.hidden) return; // paused in the background; resumes on visibilitychange
    var idle = Date.now() - c.last;
    var ms = c.fails ? Math.min(30000, CHAT_POLL.active * Math.pow(2, c.fails)) : idle < 60000 ? CHAT_POLL.active : idle < 300000 ? CHAT_POLL.quiet : CHAT_POLL.idle;
    c.timer = setTimeout(function () { poll(c); }, ms);
  }
  function poll(c) {
    if (!c || c.stopped || c.busy || c.cursor === null) return;
    c.busy = true;
    var wasBottom = nearBottom();
    api('GET', 'projects/' + c.pid + '/chat?after=' + c.cursor).then(function (d) {
      c.fails = 0;
      c.status.hidden = true;
      c.cursor = Math.max(c.cursor, d.cursor);
      if (d.items.length) {
        var fresh = d.items.some(function (m) { return !c.msgs[m.id] && m.author !== ME.email; });
        d.items.forEach(function (m) { c.msgs[m.id] = m; });
        if (fresh) c.last = Date.now();
        renderMsgs(wasBottom);
        if (fresh && !wasBottom) c.pill.hidden = false;
      } else dropExpired(c);
    }, function (e) {
      c.fails++;
      c.status.textContent = e.code === 'session' ? ERR.session : 'لا يوجد اتصال. ستظهر الرسائل الجديدة عند عودته.';
      c.status.hidden = false;
    }).then(function () { c.busy = false; schedule(c); });
  }
  var badgeAt = Date.now();
  function refreshBadge() { badgeAt = Date.now(); overview().catch(function () { /* stays as it was */ }); }
  document.addEventListener('visibilitychange', function () { if (!document.hidden && ME.email && Date.now() - badgeAt > 15000) refreshBadge(); });
  setInterval(function () { if (!document.hidden && ME.email && Date.now() - badgeAt > 110000) refreshBadge(); }, 30000);
  document.addEventListener('visibilitychange', function () {
    if (!chat) return;
    if (document.hidden) clearTimeout(chat.timer);
    else { chat.last = Date.now(); poll(chat); if (nearBottom()) markRead(chat); }
  });

  function dropExpired(c) {
    var now = new Date().toISOString(), gone = false;
    Object.keys(c.msgs).forEach(function (id) { var m = c.msgs[id]; if (m.expires_at && m.expires_at <= now) { delete c.msgs[id]; gone = true; } });
    if (gone) renderMsgs(false);
  }

  function renderMsgs(stick) {
    var c = chat;
    if (!c) return;
    var bottom = stick || nearBottom();
    var stored = {};
    var list = Object.keys(c.msgs).map(function (id) { stored[c.msgs[id].cid] = 1; return c.msgs[id]; }).sort(function (a, b) { return a.id - b.id; })
      .concat(c.pending.filter(function (p) { return !stored[p.cid]; })); // a poll may bring a message before its send has answered
    clear(c.list);
    c.older.hidden = !c.more;
    if (!list.length) add(c.list, h('p', { class: 'empty' }, 'لا توجد رسائل بعد. اكتب أول رسالة لفريق المشروع.'));
    var lastDay = '';
    list.forEach(function (m) {
      var k = dayKey(m.created_at);
      if (k !== lastDay) { add(c.list, h('p', { class: 'day' }, dayLabel(m.created_at))); lastDay = k; }
      add(c.list, bubble(m));
    });
    if (bottom) { c.pill.hidden = true; toBottom(); markRead(c); }
  }
  /** Tells the server how far this person has read the chat (unread counts on Home, Conversations and
   *  the navigation). Only while the page is visible, at most once every 5 s per chat, never backwards. */
  function markRead(c) {
    var top = 0;
    Object.keys(c.msgs).forEach(function (id) { if (+id > top) top = +id; });
    if (!top || document.hidden || top <= (c.readSent || 0)) return;
    if (c.readTimer) return;
    var wait = Math.max(0, 5000 - (Date.now() - (c.readAt || 0)));
    c.readTimer = setTimeout(function () {
      c.readTimer = null;
      if (!c.stopped && !document.hidden) sendRead(c);
    }, wait);
  }
  function sendRead(c) {
    var id = 0;
    Object.keys(c.msgs).forEach(function (k) { if (+k > id) id = +k; });
    if (id <= (c.readSent || 0)) return;
    c.readAt = Date.now();
    api('POST', 'projects/' + c.pid + '/chat/read', { last_id: id }).then(function () {
      c.readSent = Math.max(c.readSent || 0, id);
      overview().catch(function () { /* the badge refreshes on the next screen */ });
    }, function () { /* tried again on the next render */ });
  }

  function bubble(m) {
    var mine = m.author === ME.email;
    var imp = !m.pending && m.expires_at == null;
    var meta = m.pending ? (m.failed ? m.error : 'جارٍ الإرسال…') : clock(m.created_at);
    var star = m.pending ? null : h('button', { class: 'star' + (imp ? ' on' : ''), type: 'button', 'aria-pressed': imp ? 'true' : 'false',
      'aria-label': imp ? 'إلغاء حفظ الرسالة' : 'حفظ الرسالة كمهمة', onclick: function () { toggleStar(m); } }, icon(imp ? 'star-on' : 'star'));
    var content = isVoice(m) ? voiceBox(m) : h('p', { class: 'text', dir: 'auto' }, m.text);
    var b = h('div', { class: 'bubble' + (isVoice(m) ? ' has-voice' : '') },
      mine ? null : h('span', { class: 'from' }, person(m.author)),
      content,
      h('span', { class: 'when' }, imp ? h('b', { class: 'saved-tag' }, '★ محفوظة') : null, meta));
    if (m.pending && m.failed) {
      b = m.fatal ? h('div', { class: 'bubble retry has-voice' }, content, h('span', { class: 'when err' }, meta))
        : h('button', { class: 'bubble retry' + (m.voice ? ' has-voice' : ''), type: 'button', onclick: function () { sendPending(m); renderMsgs(false); } },
          content, h('span', { class: 'when err' }, meta));
      // a recording that was not sent can be thrown away (a text stays retryable, as before)
      if (m.voice && !m.sending) star = h('button', { class: 'star', type: 'button', 'aria-label': 'حذف الرسالة الصوتية غير المرسلة', onclick: function () {
        if (chat) { chat.pending.splice(chat.pending.indexOf(m), 1); renderMsgs(false); }
      } }, icon('trash'));
    }
    return h('div', { class: 'msg' + (mine ? ' mine' : '') + (imp ? ' important' : '') + (m.pending ? ' pending' : '') }, b, star);
  }

  function toggleStar(m) {
    var imp = m.expires_at == null;
    var days = ME.chat_retention_days || 7;
    if (imp && !confirm('إلغاء حفظ هذه الرسالة؟ ستعود رسالة عادية وتُحذف تلقائيًا بعد ' + days + ' أيام.')) return;
    var c = chat;
    return api('PATCH', 'chat/' + m.id, { important: !imp }).then(function (d) {
      if (c && c.msgs[d.item.id]) { c.msgs[d.item.id] = d.item; if (chat === c) renderMsgs(false); }
      toast(imp ? 'أُلغي حفظ الرسالة' : 'حُفظت الرسالة');
      return d.item;
    }, function (e) { toast(errText(e), true); });
  }

  // ---------------------------------------------------------------- voice messages
  // Recorded by the browser itself (MediaRecorder), sent exactly as recorded, never converted:
  // WebM/Opus where supported (Chrome, Android, Edge, Firefox, Safari 18.4+), MP4/AAC on older iPhones.
  // 24 kbit/s mono is about 160 KB for a full minute and clear for speech. One recording at a time,
  // at most 60 s (stops by itself). Playback loads a recording only when its play button is pressed.
  var VOICE_MAX = 60000, VOICE_BITRATE = 24000;
  var VOICE_TYPES = ['audio/webm;codecs=opus', 'audio/mp4;codecs=mp4a.40.2', 'audio/mp4'];
  var rec = null;

  function voiceType() {
    if (!window.MediaRecorder || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return null;
    for (var i = 0; i < VOICE_TYPES.length; i++) {
      try { if (MediaRecorder.isTypeSupported(VOICE_TYPES[i])) return VOICE_TYPES[i]; } catch (e) { /* old browser */ }
    }
    return null;
  }
  function isVoice(m) { return !!(m.audio_type || m.voice); }
  var AR_DIGITS = '٠١٢٣٤٥٦٧٨٩';
  /** 0:07, 1:00 in Arabic digits (shown left to right, like a clock) */
  function mmss(ms) {
    var s = Math.max(0, Math.round(ms / 1000));
    return (Math.floor(s / 60) + ':' + ('0' + s % 60).slice(-2)).replace(/\d/g, function (d) { return AR_DIGITS[d]; });
  }
  function micError(e) {
    var n = e && e.name;
    if (n === 'NotAllowedError' || n === 'SecurityError' || n === 'PermissionDeniedError') return ERR.mic_denied;
    if (n === 'NotFoundError' || n === 'DevicesNotFoundError' || n === 'OverconstrainedError') return ERR.mic_missing;
    if (n === 'NotReadableError' || n === 'TrackStartError' || n === 'AbortError') return ERR.mic_busy;
    return 'تعذر بدء التسجيل. أعد المحاولة.';
  }

  /** The bar that replaces the message box while recording: delete · time · send. */
  function recordBar(c) {
    var time = h('span', { class: 'rec-time', dir: 'ltr' }, mmss(0));
    var label = h('span', { class: 'rec-label' }, 'جارٍ التسجيل');
    var bar = h('div', { class: 'rec-bar', hidden: true, role: 'group', 'aria-label': 'تسجيل رسالة صوتية' },
      h('button', { class: 'btn light rec-cancel', type: 'button', 'aria-label': 'حذف التسجيل', onclick: function () { cancelRecording(); } }, icon('trash')),
      h('p', { class: 'rec-status', role: 'status' }, h('span', { class: 'rec-dot', 'aria-hidden': 'true' }), label, time),
      h('button', { class: 'btn round rec-send', type: 'button', 'aria-label': 'إرسال الرسالة الصوتية', onclick: function () { sendRecording(); } }, icon('send')));
    bar.time = time;
    bar.label = label;
    return bar;
  }
  function showRecordBar(c, on) {
    c.recBar.hidden = !on;
    c.composerParts.forEach(function (el) { el.hidden = on; });
    if (!on) c.syncButtons();
  }

  function startRecording(c) {
    if (rec) return;
    var type = voiceType();
    if (!type) { toast(ERR.voice_unsupported, true); return; }
    stopPlayback();
    var r = rec = { c: c, type: type, chunks: [], state: 'asking' };
    showRecordBar(c, true);
    c.recBar.label.textContent = 'جارٍ تشغيل الميكروفون…';
    c.recBar.classList.add('stopped');
    c.recBar.time.textContent = mmss(0);
    c.last = Date.now();
    navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } }).then(function (stream) {
      if (rec !== r) { stopTracks(stream); return; } // cancelled while the browser was asking
      r.stream = stream;
      var mr;
      try { mr = new MediaRecorder(stream, { mimeType: type, audioBitsPerSecond: VOICE_BITRATE }); } catch (e) { mr = new MediaRecorder(stream); }
      r.mr = mr;
      mr.ondataavailable = function (e) { if (e.data && e.data.size) r.chunks.push(e.data); };
      // the last piece of the file arrives just before 'stop': send only after it
      mr.onstop = function () { r.stopped = true; stopTracks(stream); if (r.after) r.after(); };
      mr.onerror = function () { if (rec === r) { endRecording(); toast('توقف التسجيل بسبب خطأ في المتصفح. أعد المحاولة.', true); } };
      mr.start();
      r.start = Date.now();
      r.state = 'recording';
      c.recBar.label.textContent = 'جارٍ التسجيل (حتى دقيقة)';
      c.recBar.classList.remove('stopped');
      r.timer = setInterval(function () { tickRecording(r); }, 250);
    }).catch(function (e) {
      if (rec !== r) return;
      endRecording();
      toast(r.mr ? 'تعذر بدء التسجيل. أعد المحاولة.' : micError(e), true);
    });
  }
  function tickRecording(r) {
    if (rec !== r || r.state !== 'recording') return;
    var ms = Date.now() - r.start;
    r.c.recBar.time.textContent = mmss(Math.min(ms, VOICE_MAX));
    if (ms >= VOICE_MAX) stopRecorder(r, 'full'); // the limit: stop by itself, then send or delete
  }
  function stopRecorder(r, state) {
    clearInterval(r.timer);
    r.ms = Math.min(VOICE_MAX, Date.now() - r.start);
    r.state = state;
    r.c.recBar.classList.add('stopped');
    if (state === 'full') {
      r.c.recBar.label.textContent = 'بلغ الحد الأقصى: دقيقة';
      r.c.recBar.time.textContent = mmss(VOICE_MAX);
    }
    if (r.mr && r.mr.state !== 'inactive') r.mr.stop();
  }
  function sendRecording() {
    var r = rec;
    if (!r || r.state === 'asking' || r.state === 'sending') return;
    var deliver = function () {
      if (rec !== r) return;
      var c = r.c, type = (r.mr.mimeType || r.type).split(';')[0];
      var blob = new Blob(r.chunks, { type: type });
      endRecording();
      if (r.ms < 800 || !blob.size) { toast('التسجيل قصير جدًا. اضغط الميكروفون وتحدّث ثم أرسل.', true); return; }
      var p = { cid: newCid(), voice: true, blob: blob, audio_ms: r.ms, author: ME.email, created_at: new Date().toISOString(), pending: true };
      c.pending.push(p);
      c.last = Date.now();
      renderMsgs(true);
      sendPending(p);
    };
    if (r.state === 'recording') stopRecorder(r, 'sending');
    r.state = 'sending';
    if (r.stopped) deliver(); else r.after = deliver;
  }
  function cancelRecording() {
    var r = rec;
    if (!r) return;
    r.after = null;
    if (r.state === 'recording') stopRecorder(r, 'cancelled');
    endRecording();
  }
  function endRecording() {
    var r = rec;
    if (!r) return;
    rec = null;
    clearInterval(r.timer);
    if (r.mr && r.mr.state !== 'inactive') { r.after = null; try { r.mr.stop(); } catch (e) { /* already stopped */ } }
    if (r.stream) stopTracks(r.stream);
    if (chat === r.c) showRecordBar(r.c, false);
  }
  function stopTracks(stream) { stream.getTracks().forEach(function (t) { t.stop(); }); }

  // One player for the whole page, outside the message list (the list is redrawn on every update,
  // which must not interrupt what is playing). Nothing is downloaded before play is pressed.
  var player = { audio: null, id: null, ms: 0, wait: false };
  function audioEl() {
    if (player.audio) return player.audio;
    var a = player.audio = new Audio();
    a.preload = 'none';
    ['play', 'pause', 'timeupdate'].forEach(function (ev) { a.addEventListener(ev, paintVoices); });
    a.addEventListener('playing', function () { player.wait = false; paintVoices(); });
    a.addEventListener('waiting', function () { player.wait = true; paintVoices(); });
    a.addEventListener('ended', function () { player.ended = true; paintVoices(); });
    a.addEventListener('error', function () {
      if (!player.id) return;
      toast(!navigator.onLine ? ERR.network : 'تعذر تشغيل الرسالة الصوتية. حدّث الصفحة، أو حدّث المتصفح إن تكرر ذلك.', true);
      stopPlayback();
    });
    return a;
  }
  function togglePlay(m) {
    var a = audioEl();
    if (player.id === m.id) {
      if (a.paused) { if (player.ended) { a.currentTime = 0; player.ended = false; } a.play().catch(playFailed); } else a.pause();
      return;
    }
    a.pause();
    player.id = m.id; player.ms = m.audio_ms || 0; player.wait = true; player.ended = false;
    a.src = API + 'chat/' + m.id + '/audio';
    a.play().catch(playFailed);
    paintVoices();
  }
  function playFailed(e) {
    if (e && e.name === 'AbortError') return; // another recording was started
    if (e && e.name === 'NotSupportedError') { toast('لا يستطيع هذا المتصفح تشغيل هذه الرسالة الصوتية. حدّث المتصفح أو جرّب متصفحًا آخر.', true); stopPlayback(); }
  }
  function stopPlayback() {
    if (!player.audio) return;
    player.audio.pause();
    player.audio.removeAttribute('src');
    player.id = null;
    paintVoices();
  }
  function voiceState(id) {
    var a = player.audio, on = !!a && player.id === id && id != null;
    var pos = on ? (player.ended ? 0 : a.currentTime * 1000) : 0;
    return { playing: on && !a.paused && !player.ended, wait: on && player.wait && !a.paused, pos: pos };
  }
  /** The play button, a progress line and the time: the time shown is the length, or the position while playing. */
  function voiceBox(m) {
    var pend = !!m.pending;
    var box = h('div', { class: 'voice', 'data-voice': pend ? null : String(m.id) },
      h('button', { class: 'play', type: 'button', disabled: pend ? true : null, onclick: pend ? null : function () { togglePlay(m); } }),
      h('span', { class: 'vline', 'aria-hidden': 'true' }, h('span', { class: 'vfill' })),
      h('span', { class: 'vtime', dir: 'ltr' }));
    box.ms = m.audio_ms || 0;
    paintVoice(box, pend ? null : m.id);
    return box;
  }
  function paintVoice(box, id) {
    var st = voiceState(id), btn = box.firstChild;
    clear(btn);
    add(btn, icon(st.playing ? 'pause' : id == null ? 'mic' : 'play'));
    btn.setAttribute('aria-label', st.playing ? 'إيقاف مؤقت' : 'تشغيل الرسالة الصوتية، ' + Math.round(box.ms / 1000) + ' ثانية');
    box.classList.toggle('on', st.playing);
    box.classList.toggle('wait', st.wait);
    var pct = box.ms ? Math.min(100, st.pos / box.ms * 100) : 0;
    box.querySelector('.vfill').style.inlineSize = pct + '%';
    box.lastChild.textContent = mmss(st.playing || st.pos > 0 ? st.pos : box.ms);
  }
  function paintVoices() {
    var boxes = document.querySelectorAll('.voice[data-voice]');
    for (var i = 0; i < boxes.length; i++) paintVoice(boxes[i], +boxes[i].getAttribute('data-voice'));
  }

  function showSaved(c) {
    var body = h('div', { class: 'saved-list' }, h('p', { class: 'loading' }, 'جارٍ التحميل…'));
    sheet({ title: 'الرسائل المحفوظة', body: [body], actions: [{ label: 'إغلاق', cls: 'light', value: '' }] });
    api('GET', 'projects/' + c.pid + '/chat?important=1').then(function (d) {
      clear(body);
      if (!d.items.length) { add(body, h('p', { class: 'sheet-note' }, 'لا توجد رسائل محفوظة في هذا المشروع. اضغط ☆ بجانب أي رسالة لحفظها.')); return; }
      add(body, h('ul', { class: 'plain' }, d.items.map(function (m) {
        var li = h('li', null,
          h('p', { class: 'saved-meta' }, person(m.author) + ' · ' + dayLabel(m.created_at) + ' ' + clock(m.created_at)),
          isVoice(m) ? voiceBox(m) : h('p', { class: 'text', dir: 'auto' }, m.text),
          h('button', { class: 'link', type: 'button', onclick: function () {
            toggleStar(m).then(function (item) { if (item) li.remove(); });
          } }, 'إلغاء الحفظ'));
        return li;
      })));
    }, function (e) { clear(body); add(body, h('p', { class: 'err-msg' }, errText(e))); });
  }

  // ---------------------------------------------------------------- search
  function showSearch(q) {
    render([searchBox(q), h('p', { class: 'loading' }, 'جارٍ البحث…')]);
    api('GET', 'search?q=' + encodeURIComponent(q)).then(live(function (d) {
      var rows = [];
      d.folders.forEach(function (f) {
        rows.push(h('li', null, h('a', { class: 'main', href: '#/f/' + f.id }, icon('folder', f.parent_id ? 'folder-ic' : 'proj-ic'),
          h('span', { class: 'txt' }, h('span', { class: 'name' }, f.name), h('span', { class: 'meta' }, f.path.length ? f.path.join(' / ') : 'مشروع')), icon('chev'))));
      });
      d.files.forEach(function (f) {
        rows.push(h('li', null,
          h('a', fileLink(f), icon(fileIcon(f.name), 'file-ic'),
            h('span', { class: 'txt' }, h('bdi', { class: 'name' }, f.name), h('span', { class: 'meta' }, f.path.join(' / ') + ' · ' + size(f.size)))),
          h('a', { class: 'icon-btn', href: '#/f/' + f.folder_id, 'aria-label': 'فتح المجلد' }, icon('folder', 'folder-ic'))));
      });
      render([searchBox(q),
        h('p', { class: 'section-title' }, h('span', null, 'نتائج البحث'), h('span', null, String(rows.length))),
        rows.length ? h('ul', { class: 'list' }, rows) : h('p', { class: 'empty' }, 'لا توجد نتائج.'),
        h('p', null, h('a', { href: '#/projects' }, 'العودة إلى المشاريع'))]);
    }), live(failView));
  }

  // ---------------------------------------------------------------- trash (administrator)
  function showTrash() {
    if (!ME.admin) return go('#/');
    render(h('p', { class: 'loading' }, 'جارٍ التحميل…'));
    api('GET', 'trash').then(live(function (d) {
      var rows = d.files.map(function (f) {
        return h('li', null,
          h('a', { class: 'main', href: API + 'files/' + f.id, download: f.name }, icon(fileIcon(f.name), 'file-ic'),
            h('span', { class: 'txt' }, h('bdi', { class: 'name' }, f.name),
              h('span', { class: 'meta' }, f.path.join(' / ') + ' · ' + size(f.size) + ' · حذفه ' + person(f.deleted_by) + ' ' + date(f.deleted_at)))),
          h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'خيارات', onclick: function () {
            sheet({ title: f.name, body: [h('p', { class: 'sheet-note' }, 'الحذف النهائي لا يمكن التراجع عنه.')],
              actions: [{ label: 'استعادة', value: 'restore' }, { label: 'حذف نهائي', cls: 'danger', value: 'purge' }, { label: 'إغلاق', cls: 'light', value: '' }] }).then(function (v) {
              if (v === 'restore') api('POST', 'files/' + f.id + '/restore').then(function () { toast('استُعيد الملف'); showTrash(); }, function (e) { toast(errText(e), true); });
              else if (v === 'purge') {
                if (!confirm('حذف «' + f.name + '» نهائيًا؟ لا يمكن التراجع.')) return;
                api('POST', 'files/' + f.id + '/purge').then(function () { toast('حُذف نهائيًا'); showTrash(); }, function (e) { toast(errText(e), true); });
              }
            });
          } }, icon('more')));
      });
      render([h('div', { class: 'head' }, h('a', { class: 'icon-btn back', href: '#/', 'aria-label': 'رجوع' }, icon('back')), h('h1', null, 'سلة المحذوفات')),
        h('p', { class: 'sheet-note' }, 'الملفات التي حذفها الموظفون. يمكنك استعادتها أو حذفها نهائيًا.'),
        rows.length ? h('ul', { class: 'list' }, rows) : h('p', { class: 'empty' }, 'السلة فارغة.')]);
    }), live(failView));
  }

  // ---------------------------------------------------------------- uploads
  var queue = [];
  var running = false;
  var upList = document.getElementById('upList');
  var upPanel = document.getElementById('uploads');
  var pickTarget = null;

  function pick(id, folderId) { pickTarget = folderId; var el = document.getElementById(id); el.value = ''; el.click(); }
  ['pickFiles', 'pickCamera'].forEach(function (id) {
    document.getElementById(id).addEventListener('change', function (e) {
      var files = Array.prototype.slice.call(e.target.files || []);
      if (files.length && pickTarget) enqueue(files, pickTarget);
    });
  });

  function niceName(file) {
    // phones often call every camera photo "image.jpg": give it the date and time instead
    if (/^image\.(jpe?g|png|heic)$/i.test(file.name)) {
      var d = new Date(), p = function (n) { return (n < 10 ? '0' : '') + n; };
      return 'IMG_' + d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '_' + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds()) + '.' + file.name.split('.').pop().toLowerCase();
    }
    return file.name;
  }

  function enqueue(files, folderId) {
    // the files chosen together form a batch, which may get one optional card while they upload
    var batch = { items: [], index: null };
    batch.label = h('span', { class: 'up-card-txt' }, 'التصنيف: حسب اسم كل ملف · غير متاحة لست مها');
    batch.li = h('li', { class: 'up-card' }, batch.label,
      h('button', { class: 'link', type: 'button', onclick: function () { batchCard(batch); } }, 'تصنيف هذه الملفات'));
    upList.appendChild(batch.li);
    files.forEach(function (file) {
      var it = { file: file, name: niceName(file), folderId: folderId, loaded: 0, state: 'wait', batch: batch };
      batch.items.push(it);
      it.bar = h('i');
      it.st = h('span', { class: 'up-st' }, 'في الانتظار');
      it.btn = h('button', { class: 'link', type: 'button', onclick: function () { cancelOrRetry(it); } }, 'إلغاء');
      it.li = h('li', null, h('div', { class: 'up-row' }, h('bdi', { class: 'up-name' }, it.name), it.st, it.btn), h('div', { class: 'bar' }, it.bar));
      if (file.size > ME.limits.maxFileBytes) { it.state = 'error'; setState(it, 'error', ERR.too_large); }
      else if (!file.size) { it.state = 'error'; setState(it, 'error', ERR.empty); }
      queue.push(it);
      upList.appendChild(it.li);
    });
    upPanel.hidden = false;
    updateTitle();
    run();
  }

  function setState(it, state, msg) {
    it.state = state;
    it.li.className = state === 'done' ? 'ok' : '';
    it.st.className = 'up-st' + (state === 'error' ? ' err' : state === 'done' ? ' ok' : '');
    it.st.textContent = msg;
    it.btn.textContent = state === 'error' ? 'إعادة المحاولة' : state === 'done' ? '' : 'إلغاء';
    it.btn.hidden = state === 'done' || (state === 'error' && it.file.size > ME.limits.maxFileBytes) || (state === 'error' && !it.file.size);
    updateTitle();
  }
  function progress(it, loaded) {
    it.loaded = loaded;
    var pct = Math.min(100, Math.round((loaded / it.file.size) * 100));
    it.bar.style.width = pct + '%';
    it.st.textContent = pct + '٪';
  }
  function updateTitle() {
    var left = queue.filter(function (i) { return i.state === 'wait' || i.state === 'up'; }).length;
    var errs = queue.filter(function (i) { return i.state === 'error'; }).length;
    var done = queue.filter(function (i) { return i.state === 'done'; }).length;
    document.getElementById('upTitle').textContent = left ? 'جارٍ رفع ' + left + ' ملف…' : errs ? 'لم يُرفع ' + errs + ' ملف' : 'اكتمل رفع ' + done + ' ملف';
    // all sent without errors: tidy the panel away after a moment
    clearTimeout(hideTimer);
    if (!left && !errs && done) hideTimer = setTimeout(function () { document.getElementById('upClose').click(); }, 4000);
  }
  var hideTimer;
  function cancelOrRetry(it) {
    if (it.state === 'error') { it.loaded = 0; it.bar.style.width = '0'; setState(it, 'wait', 'في الانتظار'); run(); return; }
    if (it.state === 'wait') { it.state = 'cancel'; it.li.remove(); queue.splice(queue.indexOf(it), 1); updateTitle(); return; }
    if (it.state === 'up') { it.cancelled = true; if (it.xhr) it.xhr.abort(); }
  }
  document.getElementById('upClose').addEventListener('click', function () {
    queue = queue.filter(function (i) { if (i.state === 'done') { i.li.remove(); return false; } return true; });
    upList.querySelectorAll('.up-card').forEach(function (li) { if (!queue.some(function (i) { return i.batch.li === li; })) li.remove(); });
    if (!queue.length) upPanel.hidden = true;
    else toast('ما زال هناك ملفات قيد الرفع أو بحاجة إلى إعادة محاولة.');
  });
  window.addEventListener('beforeunload', function (e) {
    if (queue.some(function (i) { return i.state === 'up' || i.state === 'wait'; })) { e.preventDefault(); e.returnValue = ''; }
  });

  function run() {
    if (running) return;
    var it = queue.filter(function (i) { return i.state === 'wait'; })[0];
    if (!it) return;
    running = true;
    it.cancelled = false;
    setState(it, 'up', '٠٪');
    var p = it.file.size <= ME.limits.singleMax ? putSmall(it) : putLarge(it);
    p.then(function (d) {
      it.fileId = d && d.id;
      // the batch card was saved while this file was on its way: give it the card now
      if (it.batch.index && it.sentIndex !== it.batch.index && it.fileId) {
        var ix = it.batch.index, b = { ids: [it.fileId], ai_ok: !!ix.ai_ok };
        if (ix.category !== undefined) b.category = ix.category;
        if (ix.description) b.description = ix.description;
        api('POST', 'files/index', b).catch(function (e) { toast(errText(e), true); });
      }
      setState(it, 'done', 'تم');
      it.bar.style.width = '100%';
      if (view.folderId === it.folderId) refreshSoon();
    }, function (e) {
      if (it.cancelled) { it.li.remove(); queue.splice(queue.indexOf(it), 1); updateTitle(); return; }
      setState(it, 'error', errText(e));
    }).then(function () { running = false; run(); });
  }
  function indexQuery(ix) {
    if (!ix) return '';
    var q = '';
    if (ix.category !== undefined) q += '&category=' + encodeURIComponent(ix.category === null ? '' : ix.category);
    if (ix.description) q += '&description=' + encodeURIComponent(ix.description);
    if (ix.ai_ok) q += '&ai_ok=1';
    return q;
  }
  /** One card for all files of a batch: files still waiting take it with their upload, files already
   *  uploaded get it in one request. Uploading never waits for it. */
  function batchCard(batch) {
    var c = cardFields(null, { upload: true, index: batch.index });
    sheet({ title: 'تصنيف ' + filesWord(batch.items.length), body: c.body,
      actions: [{ label: 'حفظ', value: 'ok', submit: true }, { label: 'إلغاء', cls: 'light', value: '' }] }).then(function (v) {
      if (v !== 'ok') return;
      var ix = c.read();
      if (!ix.description) delete ix.description;
      batch.index = ix;
      batch.label.textContent = 'التصنيف: ' + (ix.category === undefined ? 'حسب اسم كل ملف' : ix.category === null ? 'غير مصنّف' : catLabel(ix.category)) +
        (ix.description ? ' · ' + ix.description : '') + (ix.ai_ok ? ' · متاحة لست مها' : ' · غير متاحة لست مها');
      var ids = batch.items.filter(function (i) { return i.state === 'done' && i.fileId; }).map(function (i) { return i.fileId; });
      if (!ids.length) return;
      var b = { ai_ok: !!ix.ai_ok };
      if (ix.category !== undefined) b.category = ix.category;
      if (ix.description) b.description = ix.description;
      return seq(chunks(ids, 25), function (part) { return api('POST', 'files/index', Object.assign({ ids: part }, b)); })
        .then(function () { toast('حُفظ التصنيف'); if (view.folderId) refreshSoon(); });
    }).catch(function (e) { toast(errText(e), true); });
  }
  var refreshTimer;
  function refreshSoon() { clearTimeout(refreshTimer); refreshTimer = setTimeout(refresh, 400); }

  function xhrPut(it, url, blob, base) {
    return new Promise(function (resolve, reject) {
      var x = new XMLHttpRequest();
      it.xhr = x;
      x.open('PUT', url);
      x.setRequestHeader('X-AB-WS', '1');
      x.setRequestHeader('Content-Type', 'application/octet-stream');
      x.upload.onprogress = function (e) { progress(it, base + e.loaded); };
      x.onload = function () {
        var d = {};
        try { d = JSON.parse(x.responseText); } catch (e) { /* not json */ }
        if (x.status >= 200 && x.status < 300 && d.ok) resolve(d);
        else reject(fail(x.status === 401 || x.status === 0 ? 'session' : d.error || 'server', x.status));
      };
      x.onerror = function () { reject(fail('network')); };
      x.onabort = function () { reject(fail('abort')); };
      x.send(blob);
    });
  }
  function withRetry(fn, tries) {
    return fn().catch(function (e) {
      if (tries <= 1 || e.code === 'abort' || e.code === 'session' || (e.status >= 400 && e.status < 500)) throw e;
      return new Promise(function (r) { setTimeout(r, 1500); }).then(function () { return withRetry(fn, tries - 1); });
    });
  }

  function putSmall(it) {
    return withRetry(function () {
      it.sentIndex = it.batch.index;
      return xhrPut(it, API + 'folders/' + it.folderId + '/files?name=' + encodeURIComponent(it.name) + indexQuery(it.batch.index), it.file, 0);
    }, 3);
  }

  function putLarge(it) {
    var size2 = it.file.size;
    return api('POST', 'uploads', { folder_id: it.folderId, name: it.name, size: size2 }).then(function (u) {
      var parts = [];
      var n = 0;
      function next() {
        n++;
        if (n > u.parts) return Promise.resolve();
        var start = (n - 1) * u.partBytes;
        var blob = it.file.slice(start, Math.min(size2, start + u.partBytes));
        var num = n;
        return withRetry(function () { return xhrPut(it, API + 'uploads/' + encodeURIComponent(u.uploadId) + '/' + num, blob, start); }, 4)
          .then(function (d) { parts.push({ partNumber: d.partNumber, etag: d.etag }); return next(); });
      }
      return next().then(function () {
        it.st.textContent = 'جارٍ الإنهاء…';
        return withRetry(function () { it.sentIndex = it.batch.index; return api('POST', 'uploads/' + encodeURIComponent(u.uploadId) + '/complete', Object.assign({ parts: parts }, it.batch.index || {})); }, 3);
      }).catch(function (e) {
        api('DELETE', 'uploads/' + encodeURIComponent(u.uploadId)).catch(function () {});
        throw e;
      });
    });
  }

  // desktop: drag and drop files onto the folder
  var dragDepth = 0;
  document.addEventListener('dragenter', function (e) { if (view.folderId && view.tab === 'files' && hasFiles(e)) { dragDepth++; app.classList.add('dragging'); } });
  document.addEventListener('dragleave', function () { if (dragDepth && --dragDepth === 0) app.classList.remove('dragging'); });
  document.addEventListener('dragover', function (e) { if (view.folderId && view.tab === 'files' && hasFiles(e)) e.preventDefault(); });
  document.addEventListener('drop', function (e) {
    dragDepth = 0; app.classList.remove('dragging');
    if (!(view.folderId && view.tab === 'files' && hasFiles(e))) return;
    e.preventDefault();
    var files = Array.prototype.slice.call(e.dataTransfer.files || []).filter(function (f) { return f.size || f.type; });
    if (files.length) enqueue(files, view.folderId);
  });
  function hasFiles(e) { return e.dataTransfer && Array.prototype.indexOf.call(e.dataTransfer.types || [], 'Files') >= 0; }

  // close the top menu when tapping elsewhere
  document.addEventListener('click', function (e) {
    var m = document.querySelector('details.menu');
    if (m && m.open && !m.contains(e.target)) m.open = false;
  });

  // ---------------------------------------------------------------- assistant (AI)
  // Everything the assistant writes is shown as text (never HTML). Lines starting "## " become
  // headings, "- " list items; lines starting "اقتراح:" are marked as the assistant's suggestions.
  var AI_ALERT = {
    quiet: function (a) { return 'لا نشاط منذ ' + a.days + ' يومًا'; },
    open_long: function (a) { return 'مهام مفتوحة منذ ' + a.days + ' يومًا أو أكثر دون تحديث: ' + a.count; },
    waiting: function (a) { return 'عناصر بانتظار معلومة أو رد: ' + a.count; },
    open: function (a) { return 'مهام غير مكتملة: ' + a.count; },
    no_checklist: function () { return 'لا توجد قائمة مهام للمشروع'; },
    no_files: function () { return 'لا توجد ملفات في المشروع'; },
  };
  var AI_EXAMPLES_ALL = ['أي المشاريع تحتاج متابعة؟', 'ما الذي أُنجز هذا الأسبوع؟', 'ما المهام المتبقية في كل مشروع؟'];
  var AI_EXAMPLES_ONE = ['أين وصل المشروع؟', 'ما المتبقي؟', 'ما القرارات المسجلة؟'];

  function aiText(body) {
    var out = h('div', { class: 'ai-text' }), list = null;
    String(body || '').split('\n').forEach(function (raw) {
      var line = raw.replace(/\*\*/g, '').replace(/^\s+|\s+$/g, '');
      if (!line) { list = null; return; }
      var hm = line.match(/^#{1,4}\s*(.+)$/);
      if (hm) { list = null; add(out, h('h3', null, hm[1])); return; }
      var lm = line.match(/^[-•*]\s+(.+)$/);
      var txt = lm ? lm[1] : line;
      var sugg = /^اقتراح\s*:/.test(txt);
      var el = h(lm ? 'li' : 'p', { class: sugg ? 'sugg' : null }, txt);
      if (lm) { if (!list) { list = h('ul'); add(out, list); } add(list, el); } else { list = null; add(out, el); }
    });
    return out;
  }
  function aiWhen(r) {
    var by = r.created_by === 'schedule' ? 'تلقائيًا' : 'بطلب ' + r.created_by;
    return 'أُنشئ ' + date(r.created_at) + ' ' + time(r.created_at) + ' · ' + by;
  }
  function time(iso) { try { return new Date(iso).toLocaleTimeString('ar-IQ', { hour: 'numeric', minute: '2-digit' }); } catch (e) { return ''; } }
  function aiNote() { return h('p', { class: 'ai-note' }, 'تكتب ست مها (مساعدة ذكاء اصطناعي) من سجلات مساحة العمل فقط (المهام، الرسائل المحفوظة، أسماء الملفات)، ولا تقرأ محتوى الملفات ولا تغيّر شيئًا. السطور التي تبدأ بـ«اقتراح» رأيٌ من ست مها وليست حقائق مسجّلة. راجع المعلومات المهمة قبل الاعتماد عليها.'); }
  function aiStatusBanner(st) {
    if (!st || st.ready) return null;
    return h('p', { class: 'banner' }, ERR[st.reason] || errText({}));
  }
  function aiUsage(st) {
    if (!st) return null;
    var t = 'طلباتك اليوم: ' + st.used_today + ' من ' + st.daily_limit;
    if (st.budget_usd != null) t += ' · إنفاق الشهر: ' + st.month_spent_usd.toFixed(2) + ' من ' + st.budget_usd + ' دولار';
    return h('p', { class: 'ai-usage' }, t);
  }
  /** A button that runs fn() once; shows the waiting text while it runs. */
  function busyBtn(label, cls, waitLabel, fn) {
    var b = h('button', { class: 'btn block ' + (cls || ''), type: 'button' }, label);
    b.addEventListener('click', function () {
      if (b.disabled) return;
      b.disabled = true; b.textContent = waitLabel;
      fn().then(function () { b.disabled = false; b.textContent = label; }, function (e) { b.disabled = false; b.textContent = label; toast(errText(e), true); });
    });
    return b;
  }
  function alertList(alerts, withProject) {
    var main = alerts.filter(function (a) { return a.level >= 2; }), rest = alerts.filter(function (a) { return a.level < 2; });
    function row(a) {
      var items = (a.items || []).slice(0, 3);
      var inner = [h('span', { class: 'txt' },
        withProject ? h('span', { class: 'name' }, a.project) : null,
        h('span', { class: withProject ? 'meta' : 'name' }, AI_ALERT[a.type] ? AI_ALERT[a.type](a) : a.type),
        items.length ? h('span', { class: 'meta items' }, items.map(function (t) { return h('bdi', null, '«' + t + '»'); })) : null)];
      return h('li', { class: 'alert lv' + a.level }, withProject ? h('a', { class: 'main', href: '#/f/' + a.project_id + '/ai' }, inner, icon('chev')) : h('div', { class: 'main' }, inner));
    }
    var out = [];
    if (main.length) out.push(h('ul', { class: 'list alerts' }, main.map(row)));
    else out.push(h('p', { class: 'ai-empty' }, 'لا توجد تنبيهات تحتاج متابعة الآن.'));
    if (rest.length) out.push(h('details', { class: 'done-list' }, h('summary', null, 'تنبيهات أخرى (' + rest.length + ')'), h('ul', { class: 'list alerts' }, rest.map(row))));
    return out;
  }
  function askBox(projects, fixedProjectId) {
    var sel = fixedProjectId ? null : h('select', { name: 'p', 'aria-label': 'المشروع' }, h('option', { value: '' }, 'كل المشاريع'),
      projects.map(function (p) { return h('option', { value: String(p.id) }, p.name); }));
    var q = h('textarea', { name: 'q', maxlength: '600', rows: '3', placeholder: 'مثال: ' + (fixedProjectId ? AI_EXAMPLES_ONE[0] : AI_EXAMPLES_ALL[0]), 'aria-label': 'سؤالك' });
    var answer = h('div', { class: 'ai-answer', 'aria-live': 'polite' });
    var btn = h('button', { class: 'btn block', type: 'submit' }, 'اسأل ست مها');
    var chips = h('div', { class: 'chips' }, (fixedProjectId ? AI_EXAMPLES_ONE : AI_EXAMPLES_ALL).map(function (t) {
      return h('button', { class: 'chip', type: 'button', onclick: function () { q.value = t; q.focus(); } }, t);
    }));
    var form = h('form', { class: 'ai-ask', onsubmit: function (e) {
      e.preventDefault();
      var text = q.value.trim();
      if (!text) return toast(ERR.question, true);
      if (btn.disabled) return;
      btn.disabled = true; btn.textContent = 'يبحث في السجلات…';
      clear(answer);
      var pid = fixedProjectId || (sel && sel.value ? +sel.value : null);
      api('POST', 'ai/ask', { question: text, project_id: pid }).then(function (d) {
        add(clear(answer), h('div', { class: 'card ai-card' }, h('p', { class: 'ai-label' }, 'إجابة ست مها (لا تُحفظ)'), aiText(d.answer)));
      }, function (e) { add(clear(answer), h('p', { class: 'err-msg' }, errText(e))); })
        .then(function () { btn.disabled = false; btn.textContent = 'اسأل ست مها'; });
    } }, sel ? h('label', { class: 'field' }, 'عن', sel) : null, h('label', { class: 'field' }, 'سؤالك', q), chips, btn);
    return h('div', null, form, answer);
  }

  function showAi() {
    render(h('p', { class: 'loading' }, 'جارٍ التحميل…'));
    api('GET', 'ai').then(live(drawAi), live(failView));
  }
  function drawAi(d) {
    var st = d.status;
    var daily = d.daily, isToday = daily && daily.day === d.today;
    var dailyCard = h('section', { class: 'card ai-card', 'aria-labelledby': 'dailyH' },
      h('div', { class: 'card-head' }, h('h2', { id: 'dailyH' }, 'تقرير اليوم'), daily ? h('span', { class: 'ai-date' }, date(daily.day + 'T09:00:00Z')) : null),
      daily ? [isToday ? null : h('p', { class: 'sheet-note' }, 'هذا آخر تقرير متاح. لم يُنشأ تقرير لهذا اليوم بعد' + (st.ready ? '.' : '، وست مها غير متاحة الآن.')),
        aiText(daily.body), h('p', { class: 'ai-meta' }, aiWhen(daily))]
        : h('p', { class: 'ai-empty' }, 'لا يوجد تقرير بعد. يُنشأ التقرير تلقائيًا كل يوم الساعة ' + st.daily_hour + ' صباحًا بتوقيت بغداد.'),
      !isToday && st.ready ? busyBtn('إنشاء تقرير اليوم الآن', '', 'جارٍ إنشاء التقرير… (حتى دقيقة)', function () {
        return api('POST', 'ai/daily', {}).then(function (r) {
          if (r.unchanged) toast('لم تتغير السجلات منذ آخر تقرير، فهو ما زال صالحًا.');
          showAi();
        });
      }) : null);
    var projectSel = h('select', { 'aria-label': 'اختر مشروعًا' }, h('option', { value: '' }, 'اختر مشروعًا…'),
      d.projects.map(function (p) { return h('option', { value: String(p.id) }, p.name); }));
    render([
      h('section', { class: 'maha-hero' }, mahaHead(true), h('p', null, 'تتابع ست مها المشاريع والمهام والرسائل المحفوظة، وتكتب تقرير اليوم وتنبّه إلى ما يحتاج متابعة. لا تغيّر أي سجل.')),
      aiStatusBanner(st),
      dailyCard,
      h('p', { class: 'section-title' }, h('span', null, 'تنبيهات'), h('span', null, String(d.alerts.filter(function (a) { return a.level >= 2; }).length))),
      alertList(d.alerts, true),
      h('p', { class: 'section-title' }, h('span', null, 'تقرير مشروع')),
      h('div', { class: 'card pick' }, projectSel, h('button', { class: 'btn', type: 'button', onclick: function () {
        if (!projectSel.value) return toast('اختر مشروعًا أولًا.', true);
        go('#/f/' + projectSel.value + '/ai');
      } }, 'فتح')),
      h('p', { class: 'section-title' }, h('span', null, 'اسأل ست مها')),
      st.ready ? askBox(d.projects, null) : h('p', { class: 'ai-empty' }, ERR[st.reason] || ''),
      aiNote(), aiUsage(st),
    ]);
  }

  /** The project's assistant tab: alerts, report, chat summary, kept summaries, questions. */
  function drawProjectAi(project) {
    var box = h('div', { class: 'ai-project' }, h('p', { class: 'loading' }, 'جارٍ التحميل…'));
    function load() {
      api('GET', 'ai/projects/' + project.id).then(function (d) {
        if (!box.isConnected) return; // the person has moved on
        var st = d.status;
        var report = h('section', { class: 'card ai-card' },
          h('div', { class: 'card-head' }, h('h2', null, 'تقرير المشروع')),
          d.report ? [aiText(d.report.body), h('p', { class: 'ai-meta' }, aiWhen(d.report))] : h('p', { class: 'ai-empty' }, 'لا يوجد تقرير بعد.'),
          st.ready ? busyBtn(d.report ? 'تحديث التقرير' : 'إنشاء تقرير', d.report ? 'light' : '', 'جارٍ إنشاء التقرير… (حتى دقيقة)', function () {
            return api('POST', 'ai/projects/' + project.id + '/report', {}).then(function (r) { if (r.unchanged) toast('لم تتغير سجلات المشروع منذ آخر تقرير.'); load(); });
          }) : null);
        var s = d.chat_summary;
        var summary = h('section', { class: 'card ai-card' },
          h('div', { class: 'card-head' }, h('h2', null, 'ملخص المحادثة')),
          h('p', { class: 'sheet-note' }, 'يُحذف الملخص تلقائيًا مع رسائل المحادثة العادية (خلال 7 أيام) إلا إذا اخترت الاحتفاظ به.'),
          s ? [aiText(s.body), h('p', { class: 'ai-meta' }, aiWhen(s) + (s.expires_at ? ' · يُحذف ' + date(s.expires_at) : ''))] : null,
          st.ready ? busyBtn(s ? 'تلخيص من جديد' : 'تلخيص المحادثة', s ? 'light' : '', 'جارٍ التلخيص…', function () {
            return api('POST', 'ai/projects/' + project.id + '/chat-summary', {}).then(function (r) { if (r.unchanged) toast('لا رسائل جديدة منذ آخر ملخص.'); load(); });
          }) : null,
          s ? h('button', { class: 'btn block light', type: 'button', onclick: function () {
            if (!confirm('الاحتفاظ بهذا الملخص؟ سيبقى محفوظًا مثل الرسائل المهمة حتى يحذفه أحد.')) return;
            api('POST', 'ai/reports/' + s.id + '/keep', {}).then(function () { toast('حُفظ الملخص'); load(); }, function (e) { toast(errText(e), true); });
          } }, icon('star'), 'الاحتفاظ بالملخص') : null);
        var kept = d.kept.length ? h('details', { class: 'done-list' }, h('summary', null, 'ملخصات محفوظة (' + d.kept.length + ')'),
          h('div', { class: 'kept' }, d.kept.map(function (k) {
            return h('section', { class: 'card ai-card kept-card' }, aiText(k.body),
              h('p', { class: 'ai-meta' }, aiWhen(k) + ' · احتفظ به ' + k.kept_by),
              h('button', { class: 'link', type: 'button', onclick: function () {
                if (!confirm('حذف هذا الملخص المحفوظ؟')) return;
                api('DELETE', 'ai/reports/' + k.id).then(function () { toast('حُذف الملخص'); load(); }, function (e) { toast(errText(e), true); });
              } }, 'حذف الملخص'));
          }))) : null;
        add(clear(box), [aiStatusBanner(st),
          h('p', { class: 'section-title' }, h('span', null, 'تنبيهات المشروع')), alertList(d.alerts, false),
          report, summary, kept,
          h('p', { class: 'section-title' }, h('span', null, 'اسأل عن هذا المشروع')),
          st.ready ? askBox([], project.id) : null,
          aiNote(), aiUsage(st)]);
      }, function (e) { add(clear(box), h('p', { class: 'banner' }, errText(e))); });
    }
    load();
    return box;
  }

  // ---------------------------------------------------------------- agenda (V2 Phase 3, brief D3)
  // Company zone: Asia/Baghdad, UTC+3 all year. Times are typed and shown in Baghdad time; a person
  // whose device is in another zone also sees their own time, and may type in it.
  var ECAT = {}, ECATS = []; // event categories, from /me
  var BGD_OFF = 3 * 3600000;
  var LOCAL_DIFFERS = new Date().getTimezoneOffset() !== -180;
  var AG = { cat: '', proj: '' }; // agenda filters, kept while the page is open
  var WEEKDAYS = ['السبت', 'الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة'];
  function bgdDate(iso) { return new Date(Date.parse(iso) + BGD_OFF).toISOString().slice(0, 10); }
  function bgdHm(iso) { return new Date(Date.parse(iso) + BGD_OFF).toISOString().slice(11, 16); }
  function todayBgd() { return bgdDate(new Date().toISOString()); }
  function addD(d, n) { return new Date(Date.parse(d + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10); }
  function midnightBgd(d) { return new Date(Date.parse(d + 'T00:00:00Z') - BGD_OFF).toISOString(); }
  function weekStart(d) { return addD(d, -((new Date(d + 'T00:00:00Z').getUTCDay() + 1) % 7)); } // weeks start on Saturday
  function dLabel(d, long) {
    var o = long === false ? { day: 'numeric', month: 'long' } : { weekday: 'long', day: 'numeric', month: 'long' };
    o.timeZone = 'UTC';
    return new Date(d + 'T12:00:00Z').toLocaleDateString('ar-IQ', o);
  }
  function monthLabel(d) { return new Date(d + 'T12:00:00Z').toLocaleDateString('ar-IQ', { month: 'long', year: 'numeric', timeZone: 'UTC' }); }
  function bgdClock(iso) { return new Date(iso).toLocaleTimeString('ar-IQ', { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Baghdad' }); }
  function lastDay(e) { return addD(e.end_date, -1); }
  /** «١٠:٠٠ ص – ١١:٣٠ ص» (Baghdad), or «طوال اليوم», with the date when asked. */
  function eventWhen(e, withDate) {
    if (e.all_day) {
      var last = lastDay(e);
      if (last === e.start_date) return (withDate ? dLabel(e.start_date) + '، ' : '') + 'طوال اليوم';
      return 'من ' + dLabel(e.start_date, false) + ' إلى ' + dLabel(last, false);
    }
    var s = (withDate ? dLabel(bgdDate(e.start_at)) + '، ' : '') + bgdClock(e.start_at);
    if (e.end_at) s += ' – ' + (bgdDate(e.end_at) === bgdDate(e.start_at) ? '' : dLabel(bgdDate(e.end_at), false) + ' ') + bgdClock(e.end_at);
    return s;
  }
  function localWhen(e) {
    if (e.all_day || !LOCAL_DIFFERS) return null;
    return 'بتوقيتك: ' + new Date(e.start_at).toLocaleString('ar-IQ', { weekday: 'short', hour: 'numeric', minute: '2-digit' });
  }
  function eventMeta(e) {
    return [ECAT[e.category] || '', e.project || '', e.location || ''].filter(Boolean).join(' · ');
  }
  function projectList() { return api('GET', 'projects').then(function (d) { return d.projects || []; }); }

  function agendaRange(mode, d) {
    if (mode === 'day') return { from: midnightBgd(d), to: midnightBgd(addD(d, 1)), days: [d] };
    if (mode === 'week') { var s = weekStart(d), days = []; for (var i = 0; i < 7; i++) days.push(addD(s, i)); return { from: midnightBgd(s), to: midnightBgd(addD(s, 7)), days: days }; }
    if (mode === 'month') {
      var first = d.slice(0, 8) + '01', g = weekStart(first), cells = [];
      for (var j = 0; j < 42; j++) cells.push(addD(g, j));
      return { from: midnightBgd(g), to: midnightBgd(addD(g, 42)), days: cells, month: first.slice(0, 7) };
    }
    return null;
  }
  function onDay(e, d) { return e.span_start < midnightBgd(addD(d, 1)) && e.span_end > midnightBgd(d); }

  function showAgenda(mode, d) {
    mode = mode || 'upcoming';
    d = d && /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : todayBgd();
    loadingView(4);
    var range = agendaRange(mode, d);
    var p = range ? api('GET', 'agenda?from=' + encodeURIComponent(range.from) + '&to=' + encodeURIComponent(range.to)) : api('GET', 'agenda/upcoming');
    Promise.all([p, projectList()]).then(live(function (res) {
      drawAgenda(mode, d, range, res[0].events, res[1]);
    }), live(failView));
  }

  function drawAgenda(mode, d, range, events, projects) {
    var shown = events.filter(function (e) { return (!AG.cat || e.category === AG.cat) && (!AG.proj || String(e.project_id) === AG.proj); });
    var tab = function (m, label) { return h('a', { href: '#/agenda' + (m === 'upcoming' ? '' : '/' + m + '/' + d), 'aria-current': mode === m ? 'page' : null }, label); };
    var catSel = h('select', { class: 'view-pick', 'aria-label': 'نوع الموعد', onchange: function () { AG.cat = catSel.value; drawAgenda(mode, d, range, events, projects); } },
      h('option', { value: '' }, 'كل الأنواع'), ECATS.map(function (c) { return h('option', { value: c.key, selected: AG.cat === c.key ? true : null }, c.label); }));
    var projSel = h('select', { class: 'view-pick', 'aria-label': 'المشروع', onchange: function () { AG.proj = projSel.value; drawAgenda(mode, d, range, events, projects); } },
      h('option', { value: '' }, 'كل المشاريع'), projects.map(function (p) { return h('option', { value: String(p.id), selected: AG.proj === String(p.id) ? true : null }, p.name); }));
    var body;
    if (mode === 'upcoming') body = drawUpcoming(shown);
    else if (mode === 'month') body = drawMonth(d, range, shown);
    else body = range.days.map(function (day) { return dayBlock(day, shown.filter(function (e) { return onDay(e, day); }), mode === 'week'); });
    var step = mode === 'day' ? 1 : mode === 'week' ? 7 : 0;
    var prev = mode === 'month' ? addD(d.slice(0, 8) + '01', -1).slice(0, 8) + '01' : addD(d, -step);
    var next = mode === 'month' ? addD(d.slice(0, 8) + '28', 7).slice(0, 8) + '01' : addD(d, step);
    var title = mode === 'day' ? dLabel(d) : mode === 'week' ? 'أسبوع ' + dLabel(range.days[0], false) : mode === 'month' ? monthLabel(d) : '';
    var pager = mode === 'upcoming' ? null : h('div', { class: 'ag-pager' },
      h('a', { class: 'icon-btn', href: '#/agenda/' + mode + '/' + prev, 'aria-label': mode === 'month' ? 'الشهر السابق' : mode === 'week' ? 'الأسبوع السابق' : 'اليوم السابق' }, icon('back')),
      h('h2', { class: 'ag-title' }, title),
      h('a', { class: 'icon-btn', href: '#/agenda/' + mode + '/' + next, 'aria-label': mode === 'month' ? 'الشهر التالي' : mode === 'week' ? 'الأسبوع التالي' : 'اليوم التالي' }, icon('chev')),
      h('a', { class: 'btn light small', href: '#/agenda/' + mode + '/' + todayBgd() }, 'اليوم'));
    render([
      h('div', { class: 'page-head with-action' },
        h('div', null, h('h1', null, 'أجندة الشركة'), h('p', { class: 'page-sub' }, 'الأوقات بتوقيت بغداد' + (LOCAL_DIFFERS ? '، ويظهر وقتك المحلي أيضًا' : ''))),
        h('button', { class: 'btn', type: 'button', onclick: function () { eventForm(null, mode === 'upcoming' ? todayBgd() : d, projects); } }, icon('plus'), 'موعد جديد')),
      h('nav', { class: 'tabs', 'aria-label': 'طريقة العرض' }, tab('upcoming', 'القادمة'), tab('day', 'اليوم'), tab('week', 'الأسبوع'), tab('month', 'الشهر')),
      h('div', { class: 'ag-filters' }, catSel, projSel),
      pager,
      body,
    ]);
  }

  function drawUpcoming(events) {
    if (!events.length) return h('p', { class: 'empty' }, AG.cat || AG.proj ? 'لا مواعيد قادمة بهذه التصفية.' : 'لا مواعيد في الأيام الستين القادمة.');
    var today = todayBgd(), groups = [], by = {};
    events.forEach(function (e) {
      var d = e.all_day ? e.start_date : bgdDate(e.start_at);
      if (d < today) d = today; // still running
      if (!by[d]) { by[d] = []; groups.push(d); }
      by[d].push(e);
    });
    return groups.map(function (d) { return dayBlock(d, by[d], true); });
  }

  function dayBlock(d, events, withHead) {
    var today = todayBgd();
    var head = withHead ? h('h2', { class: 'ag-day' + (d === today ? ' today' : '') }, h('a', { href: '#/agenda/day/' + d }, d === today ? 'اليوم، ' + dLabel(d, false) : d === addD(today, 1) ? 'غدًا، ' + dLabel(d, false) : dLabel(d))) : null;
    return h('section', { class: 'ag-block' }, head,
      events.length ? h('ul', { class: 'list ag-list' }, events.map(eventRow)) : h('p', { class: 'empty-inline' }, 'لا مواعيد.'));
  }

  function eventRow(e) {
    var cancelled = e.status === 'cancelled';
    var time = e.all_day ? 'طوال اليوم' : bgdClock(e.start_at);
    return h('li', { class: cancelled ? 'cancelled' : null }, h('button', { class: 'main', type: 'button', onclick: function () { eventSheet(e); } },
      h('span', { class: 'ag-time' }, time),
      h('span', { class: 'txt' }, h('span', { class: 'name' }, e.title, cancelled ? h('span', { class: 'tag' }, 'ملغى') : null),
        h('span', { class: 'meta' }, eventMeta(e) || ' ')),
      e.remind_minutes != null && !cancelled ? h('span', { class: 'ag-bell', 'aria-label': 'عليه تذكير' }, icon('bell')) : null));
  }

  function drawMonth(d, range, events) {
    var today = todayBgd();
    var grid = h('div', { class: 'ag-month' },
      h('div', { class: 'ag-wk', 'aria-hidden': 'true' }, WEEKDAYS.map(function (w) { return h('span', null, w); })));
    for (var r = 0; r < 6; r++) {
      var row = h('div', { class: 'ag-wk' });
      for (var c = 0; c < 7; c++) {
        var day = range.days[r * 7 + c];
        var list = events.filter(function (e) { return e.status === 'active' && onDay(e, day); });
        var label = dLabel(day) + (list.length ? '، ' + (list.length === 1 ? 'موعد واحد' : list.length === 2 ? 'موعدان' : NUM.format(list.length) + ' مواعيد') : '');
        add(row, h('a', { href: '#/agenda/day/' + day, 'aria-label': label,
          class: 'ag-cell' + (day.slice(0, 7) !== range.month ? ' out' : '') + (day === today ? ' today' : '') + (list.length ? ' has' : '') },
        h('span', { class: 'ag-num', 'aria-hidden': 'true' }, NUM.format(+day.slice(8))),
        list.slice(0, 2).map(function (e) { return h('span', { class: 'ag-chip', 'aria-hidden': 'true' }, e.title); }),
        list.length ? h('span', { class: 'ag-dots', 'aria-hidden': 'true' }, list.length > 2 ? '+' + NUM.format(list.length - 2) : '') : null));
      }
      add(grid, row);
      if (range.days[(r + 1) * 7] && range.days[(r + 1) * 7].slice(0, 7) > range.month) break;
    }
    return h('div', { class: 'card ag-month-card' }, grid);
  }

  function eventSheet(e) {
    var cancelled = e.status === 'cancelled';
    var rows = [
      h('p', { class: 'ag-when' }, icon('calendar'), h('span', null, eventWhen(e, true), e.all_day ? null : h('span', { class: 'muted' }, ' (بغداد)'))),
      localWhen(e) ? h('p', { class: 'field-hint' }, localWhen(e)) : null,
      h('p', null, h('b', null, 'النوع: '), ECAT[e.category] || ''),
      e.project ? h('p', null, h('b', null, 'المشروع: '), h('a', { href: '#/f/' + e.project_id, onclick: function () { dlg.close('link'); } }, e.project)) : null,
      e.location ? h('p', null, h('b', null, 'المكان: '), e.location) : null,
      e.description ? h('p', { class: 'ag-desc' }, e.description) : null,
      e.remind_minutes != null ? h('p', null, h('b', null, 'التذكير: '), remindLabel(e.remind_minutes, e.all_day)) : null,
      h('p', { class: 'sheet-note' }, 'أضافه ', h('bdi', null, person(e.created_by)), '، ' + date(e.created_at),
        e.updated_at !== e.created_at ? ['. آخر تعديل: ', h('bdi', null, person(e.updated_by)), '، ' + date(e.updated_at)] : null,
        cancelled ? ['. ألغاه ', h('bdi', null, person(e.cancelled_by)), '، ' + date(e.cancelled_at)] : null, '.'),
    ];
    sheet({ title: (cancelled ? 'ملغى: ' : '') + e.title, body: rows, actions: cancelled
      ? [{ label: 'استعادة الموعد', value: 'restore' }, { label: 'إغلاق', cls: 'light', value: 'cancel' }]
      : [{ label: 'تعديل', value: 'edit' }, { label: 'إلغاء الموعد', cls: 'light danger', value: 'drop' }, { label: 'إغلاق', cls: 'light', value: 'cancel' }] })
      .then(function (v) {
        if (v === 'edit') projectList().then(function (ps) { eventForm(e, null, ps); }, oops);
        if (v === 'drop') {
          confirmSheet('إلغاء «' + e.title + '»؟', 'يبقى في الأجندة مشطوبًا ويمكن استعادته.', 'إلغاء الموعد').then(function (ok) {
            if (ok) api('POST', 'agenda/' + e.id + '/cancel', {}).then(function () { toast('أُلغي الموعد.'); route(); }, oops);
          });
        }
        if (v === 'restore') api('POST', 'agenda/' + e.id + '/restore', {}).then(function () { toast('استُعيد الموعد.'); route(); }, oops);
      });
  }
  function confirmSheet(title, text, okLabel) {
    return sheet({ title: title, body: [h('p', null, text)], actions: [{ label: okLabel, cls: 'danger', value: 'ok' }, { label: 'تراجع', cls: 'light', value: 'cancel' }] })
      .then(function (v) { return v === 'ok'; });
  }

  var REMIND_TIMED = [[0, 'عند البدء'], [10, 'قبل ١٠ دقائق'], [30, 'قبل ٣٠ دقيقة'], [60, 'قبل ساعة'], [120, 'قبل ساعتين'], [1440, 'قبل يوم']];
  var REMIND_DAY = [[1440, 'في اليوم السابق (من منتصف الليل)']];
  function remindLabel(m, allDay) {
    var hit = (allDay ? REMIND_DAY : REMIND_TIMED).filter(function (x) { return x[0] === m; })[0];
    return hit ? hit[1] : '';
  }

  /** New event (e null) or edit. draft: the values typed before a check failed, to show again. */
  function eventForm(e, preset, projects, draft) {
    var v = draft || (e ? {
      title: e.title, category: e.category, project_id: e.project_id ? String(e.project_id) : '', all_day: !!e.all_day,
      date: e.all_day ? e.start_date : bgdDate(e.start_at), until: e.all_day && lastDay(e) !== e.start_date ? lastDay(e) : '',
      start: e.all_day ? '' : bgdHm(e.start_at), end: e.end_at ? bgdHm(e.end_at) : '', local: false,
      endDays: e.end_at ? Math.round((Date.parse(bgdDate(e.end_at)) - Date.parse(bgdDate(e.start_at))) / 864e5) : 0,
      remind: e.remind_minutes == null ? '' : String(e.remind_minutes), location: e.location || '', description: e.description || '',
    } : { title: '', category: 'meeting', project_id: AG.proj || '', all_day: false, date: preset || todayBgd(), until: '', start: '10:00', end: '', endDays: 0, local: false, remind: '30', location: '', description: '' });
    var title = h('input', { type: 'text', name: 'title', maxlength: '120', required: true, autocomplete: 'off', value: v.title });
    var cat = h('select', { name: 'category' }, ECATS.map(function (c) { return h('option', { value: c.key, selected: v.category === c.key ? true : null }, c.label); }));
    var proj = h('select', { name: 'project' }, h('option', { value: '' }, 'بلا مشروع'),
      projects.map(function (p) { return h('option', { value: String(p.id), selected: v.project_id === String(p.id) ? true : null }, p.name); }));
    var allDay = h('input', { type: 'checkbox', name: 'all_day', checked: v.all_day ? true : null });
    var dateIn = h('input', { type: 'date', name: 'date', required: true, value: v.date });
    var untilIn = h('input', { type: 'date', name: 'until', value: v.until });
    var startIn = h('input', { type: 'time', name: 'start', value: v.start });
    var endIn = h('input', { type: 'time', name: 'end', value: v.end });
    var localIn = LOCAL_DIFFERS ? h('input', { type: 'checkbox', name: 'local', checked: v.local ? true : null }) : null;
    var remind = h('select', { name: 'remind' });
    var loc = h('input', { type: 'text', name: 'location', maxlength: '120', autocomplete: 'off', value: v.location });
    var desc = h('textarea', { name: 'description', maxlength: '1000', rows: '3' });
    desc.value = v.description;
    var timedBox = h('div', { class: 'ag-pair' }, h('label', null, 'من الساعة', startIn), h('label', null, 'حتى الساعة (اختياري)', endIn));
    var untilBox = h('label', null, 'حتى تاريخ (اختياري، لعدة أيام)', untilIn);
    var localBox = localIn ? h('label', { class: 'check-row' }, localIn, h('span', null, 'أدخل الوقت بتوقيتي المحلي (لا بتوقيت بغداد)')) : null;
    function sync() {
      var day = allDay.checked;
      timedBox.hidden = day; untilBox.hidden = !day;
      dlg.querySelectorAll('[data-timed]').forEach(function (n) { n.hidden = day; });
      if (localBox) localBox.hidden = day;
      startIn.required = !day;
      var keep = remind.value || v.remind;
      clear(remind);
      add(remind, [h('option', { value: '' }, 'بلا تذكير'), (day ? REMIND_DAY : REMIND_TIMED).map(function (x) { return h('option', { value: String(x[0]) }, x[1]); })]);
      remind.value = (day ? REMIND_DAY : REMIND_TIMED).some(function (x) { return String(x[0]) === keep; }) ? keep : '';
    }
    allDay.addEventListener('change', sync);
    sync();
    function read() {
      return { title: title.value.trim(), category: cat.value, project_id: proj.value, all_day: allDay.checked, date: dateIn.value, until: untilIn.value,
        start: startIn.value, end: endIn.value, endDays: v.endDays || 0, local: !!(localIn && localIn.checked), remind: remind.value, location: loc.value.trim(), description: desc.value.trim() };
    }
    sheet({ title: e ? 'تعديل الموعد' : 'موعد جديد', body: [
      h('label', null, 'العنوان', title),
      h('label', null, 'النوع', cat),
      h('label', null, 'المشروع (اختياري)', proj),
      h('label', { class: 'check-row' }, allDay, h('span', null, 'طوال اليوم')),
      h('label', null, 'التاريخ', dateIn), untilBox, timedBox,
      v.endDays > 0 ? h('p', { class: 'field-hint', 'data-timed': '' }, 'ينتهي هذا الموعد بعد ' + (v.endDays === 1 ? 'يوم' : NUM.format(v.endDays) + ' أيام') + ' من بدايته.') : h('p', { class: 'field-hint', 'data-timed': '' }, 'وقت انتهاء قبل وقت البدء يعني اليوم التالي.'),
      localBox,
      h('label', null, 'التذكير', remind),
      h('p', { class: 'field-hint' }, 'يظهر التذكير في مساحة العمل، وعلى الهاتف لمن فعّل التنبيهات (قد يتأخر حتى ٥ دقائق).'),
      h('label', null, 'المكان (اختياري)', loc),
      h('label', null, 'تفاصيل (اختياري)', desc),
    ], actions: [{ label: e ? 'حفظ التعديل' : 'إضافة إلى الأجندة', value: 'ok', submit: true }, { label: 'إلغاء', cls: 'light', value: 'cancel' }] })
      .then(function (res) {
        if (res !== 'ok') return;
        var x = read(), b = buildEvent(x);
        if (b.error) { toast(b.error, true); return eventForm(e, preset, projects, x); }
        if (e) b.body.if_updated = e.updated_at;
        api(e ? 'PATCH' : 'POST', e ? 'agenda/' + e.id : 'agenda', b.body).then(function (r) {
          toast(e ? 'حُفظ التعديل.' : 'أُضيف الموعد إلى الأجندة.');
          var ev = r.event, d = ev.all_day ? ev.start_date : bgdDate(ev.start_at);
          var hash = location.hash.replace(/^#\/?/, '');
          if (/^agenda/.test(hash)) { if (/^agenda\/(day|week|month)\//.test(hash)) go('#/agenda/' + hash.split('/')[1] + '/' + d); else route(); }
          else route();
        }, function (err) {
          if (err.code === 'changed' && e) {
            api('GET', 'agenda/' + e.id).then(function (fresh) { toast(ERR.changed_event, true); eventForm(fresh.event, preset, projects, x); }, oops);
            return;
          }
          toast(errText(err), true);
          eventForm(e, preset, projects, x);
        });
      });
  }

  /** Typed values → request body (UTC instants for timed events), or { error }. */
  function buildEvent(x) {
    if (!x.title) return { error: 'اكتب عنوان الموعد.' };
    if (!x.date) return { error: 'اختر التاريخ.' };
    var b = { title: x.title, category: x.category, project_id: x.project_id ? +x.project_id : null, all_day: x.all_day,
      remind_minutes: x.remind === '' ? null : +x.remind, location: x.location || null, description: x.description || null };
    if (x.all_day) {
      if (x.until && x.until < x.date) return { error: 'تاريخ النهاية قبل تاريخ البداية.' };
      b.start_date = x.date; b.end_date = addD(x.until || x.date, 1);
      return { body: b };
    }
    if (!x.start) return { error: 'اختر وقت البدء.' };
    var toIso = function (hm) {
      var p = x.date.split('-').map(Number), t = hm.split(':').map(Number);
      return x.local ? new Date(p[0], p[1] - 1, p[2], t[0], t[1]).toISOString() : new Date(Date.UTC(p[0], p[1] - 1, p[2], t[0], t[1]) - BGD_OFF).toISOString();
    };
    b.start_at = toIso(x.start);
    if (x.end) {
      // the end keeps its distance in days (an edited multi-day event); an end at or before the start is the next day
      var endMs = Date.parse(toIso(x.end)) + (x.endDays || 0) * 864e5;
      if (endMs <= Date.parse(b.start_at)) endMs += 864e5;
      b.end_at = new Date(endMs).toISOString();
    } else b.end_at = null;
    return { body: b };
  }

  // ---- reminders inside the workspace: Home lists them; a bar shows each new one once
  var SEEN_KEY = 'ab-ws-reminded';
  function remindOnce(list) {
    if (!list || !list.length) return;
    var seen;
    try { seen = JSON.parse(localStorage.getItem(SEEN_KEY) || '[]'); } catch (e) { seen = []; }
    var fresh = list.filter(function (e) { return seen.indexOf(e.id + '@' + e.remind_at) < 0; });
    if (!fresh.length) return;
    seen = seen.concat(fresh.map(function (e) { return e.id + '@' + e.remind_at; })).slice(-100);
    try { localStorage.setItem(SEEN_KEY, JSON.stringify(seen)); } catch (e) { /* private mode */ }
    var e0 = fresh[0];
    var bar = document.getElementById('remBar');
    if (!bar) {
      // the live region goes in empty first, so screen readers announce the text put in it next
      bar = h('div', { id: 'remBar', class: 'rem-bar', role: 'status' });
      document.querySelector('header.top').insertAdjacentElement('afterend', bar);
    }
    clear(bar);
    add(bar, [icon('bell'), h('p', null, h('b', null, 'تذكير: '), e0.title, h('span', { class: 'muted' }, ' · ' + eventWhen(e0, true)),
      fresh.length > 1 ? h('span', { class: 'muted' }, ' (و' + (fresh.length === 2 ? 'تذكير آخر' : NUM.format(fresh.length - 1) + ' تذكيرات أخرى') + ')') : null),
      h('a', { class: 'btn light small', href: '#/agenda/day/' + (e0.all_day ? e0.start_date : bgdDate(e0.start_at)), onclick: function () { bar.hidden = true; } }, 'عرض'),
      h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'إغلاق التذكير', onclick: function () { bar.hidden = true; } }, icon('close'))]);
    bar.hidden = false;
  }

  function homeAgenda(a) {
    var out = [];
    if (a.reminders.length) {
      out.push(sectionTitle('تذكيرات الآن', a.reminders.length, { href: '#/agenda', label: 'الأجندة' }));
      out.push(h('ul', { class: 'list ag-list rem-list' }, a.reminders.map(eventRow)));
    }
    out.push(sectionTitle('اليوم في الأجندة', null, a.reminders.length ? null : { href: '#/agenda', label: 'الأجندة' }));
    var today = a.today.filter(function (e) { return !a.reminders.some(function (r) { return r.id === e.id; }); });
    out.push(today.length ? h('ul', { class: 'list ag-list' }, today.map(eventRow))
      : h('p', { class: 'empty-inline' }, a.reminders.length ? 'لا مواعيد أخرى اليوم.' : 'لا مواعيد اليوم.', ' ', h('a', { href: '#/agenda' }, 'افتح الأجندة')));
    return out;
  }

  // ---- phone notifications (optional; owner decision 2). Pushes carry no data: sw.js fetches the text.
  function pushSupported() { return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window; }
  function isIos() { return /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1); }
  function standalone() { return (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) || navigator.standalone === true; }
  function keyBytes(b64) {
    var s = atob(b64.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((b64.length + 3) % 4)), out = new Uint8Array(s.length);
    for (var i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
    return out;
  }
  function currentSub() {
    return navigator.serviceWorker.getRegistration('/workspace/').then(function (r) { return r ? r.pushManager.getSubscription() : null; });
  }
  var IOS_HELP = ['على iPhone وiPad (iOS 16.4 أو أحدث): افتح مساحة العمل في Safari، واضغط زر المشاركة ',
    h('span', { 'aria-hidden': 'true' }, '⎋'), ' ثم «إضافة إلى الشاشة الرئيسية». افتح مساحة العمل من الأيقونة الجديدة، ثم ارجع إلى هنا لتفعيل التنبيهات.'];
  function pushSheet() {
    var close = [{ label: 'إغلاق', cls: 'light', value: 'cancel' }];
    var intro = h('p', null, 'تصل تذكيرات الأجندة إلى هذا الجهاز حتى ومساحة العمل مغلقة. لا يُرسل في التنبيه نفسه أي نص: يجلب الجهاز نص التذكير من مساحة العمل بعد تسجيل دخولك. التذكيرات تظهر داخل مساحة العمل دائمًا، فعّلت التنبيهات أم لا.');
    if (!pushSupported()) {
      return sheet({ title: 'تنبيهات الهاتف', body: [intro, h('p', { class: 'banner' }, isIos() && !standalone() ? IOS_HELP : 'هذا المتصفح لا يدعم تنبيهات الهاتف. جرّب Chrome على Android، أو مساحة العمل مضافة إلى الشاشة الرئيسية على iPhone.')], actions: close });
    }
    var status = h('p', { class: 'push-state', role: 'status' }, 'جارٍ التحقق…');
    var btns = h('div', { class: 'push-btns' });
    sheet({ title: 'تنبيهات الهاتف', body: [intro, status, btns], actions: close, noFocus: true });
    Promise.all([api('GET', 'push/key'), currentSub()]).then(function (r) {
      var key = r[0].key, sub = r[1];
      clear(btns);
      if (!key) { status.textContent = 'التنبيهات غير مفعّلة في مساحة العمل بعد.'; return; }
      if (Notification.permission === 'denied') { status.textContent = 'التنبيهات ممنوعة لهذا الموقع في إعدادات المتصفح. اسمح بها من الإعدادات ثم عد إلى هنا.'; return; }
      if (sub) {
        api('POST', 'push/subscribe', { endpoint: sub.endpoint }).catch(function () { /* shown on the next try */ });
        status.textContent = 'التنبيهات مفعّلة على هذا الجهاز.';
        add(btns, [
          h('button', { class: 'btn block', type: 'button', onclick: function () {
            api('POST', 'push/test', {}).then(function () { status.textContent = 'أُرسل تنبيه تجريبي. يصل خلال ثوانٍ.'; }, function (e) { status.textContent = errText(e); });
          } }, 'إرسال تنبيه تجريبي'),
          h('button', { class: 'btn block light', type: 'button', onclick: function () {
            var ep = sub.endpoint;
            sub.unsubscribe().catch(function () { /* already gone */ }).then(function () { return api('POST', 'push/unsubscribe', { endpoint: ep }); })
              .then(function () { dlg.close('cancel'); toast('أُوقفت التنبيهات على هذا الجهاز.'); }, function (e) { status.textContent = errText(e); });
          } }, 'إيقاف التنبيهات على هذا الجهاز')]);
        return;
      }
      status.textContent = 'التنبيهات غير مفعّلة على هذا الجهاز.';
      add(btns, h('button', { class: 'btn block', type: 'button', onclick: function () {
        // asked straight from the tap: Safari allows the permission prompt only from a user gesture
        Notification.requestPermission().then(function (perm) {
          if (perm !== 'granted') throw fail('push_denied');
          status.textContent = 'جارٍ التفعيل…';
          return navigator.serviceWorker.register('sw.js', { scope: '/workspace/' }).then(function () { return navigator.serviceWorker.ready; });
        }).then(function (reg) {
          return reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(key) });
        }).then(function (s) { return api('POST', 'push/subscribe', { endpoint: s.endpoint }); })
          .then(function () { dlg.close('cancel'); toast('فُعّلت التنبيهات على هذا الجهاز.'); }, function (e) { status.textContent = errText(e); });
      } }, 'تفعيل التنبيهات على هذا الجهاز'));
    }, function (e) { status.textContent = errText(e); });
  }
  // a tap on a notification while the workspace is open: show the day it points to
  if ('serviceWorker' in navigator) navigator.serviceWorker.addEventListener('message', function (ev) {
    var u = ev.data && ev.data.open;
    if (typeof u === 'string' && /^#\/agenda/.test(u)) location.hash = u;
  });

  // ---------------------------------------------------------------- start
  api('GET', 'me').then(function (d) {
    ME = d;
    (d.categories || []).forEach(function (c) { CAT[c.key] = c.label; CATS.push(c); });
    (d.event_categories || []).forEach(function (c) { ECAT[c.key] = c.label; ECATS.push(c); });
    document.getElementById('who').textContent = person(d.email);
    document.getElementById('whoFull').textContent = d.email;
    document.getElementById('trashLink').hidden = !d.admin;
    document.getElementById('exportLink').hidden = !d.admin;
    document.getElementById('pushLink').addEventListener('click', function () { document.querySelectorAll('details.menu').forEach(function (m) { m.open = false; }); pushSheet(); });
    bootDone();
    window.addEventListener('hashchange', route);
    route();
    // Home, Tasks and Conversations load the overview themselves; elsewhere fetch it once for the badge
    if (!/^(|tasks|chats)$/.test(location.hash.replace(/^#\/?/, ''))) overview().catch(function () { /* badge stays hidden */ });
  }, function (e) { bootDone(); failView(e); });
})();
