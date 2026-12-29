/* Albahrany Group staff workspace: projects, folders, files and one checklist per project.
   Mobile first. Everything users typed is put on the page as text (never as HTML).
   Screens (in the address hash, so the phone's back button works):
     #/            home: today at a glance, the team, what needs attention, projects
     #/projects    projects + search
     #/files       file search and the newest files of every project
     #/tasks       open checklist items of every project
     #/chats       every project chat, latest message and unread count
     #/f/<id>      a project or folder: its files
     #/f/<id>/tasks  the project's checklist
     #/f/<id>/deals  the project's transactions («المعاملات»)
     #/f/<id>/chat   the project's chat
     #/brain       the company brain: conversation, work, team, settings (hq-brain.js)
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

  var ERR = {
    exists: 'يوجد مورد بهذا الاسم.',
    name: 'اكتب اسم المورد.',
    website: 'عنوان الموقع غير صالح.',
    subject: 'اكتب موضوع المراسلة.',
    kind: 'اختر نوع المراسلة.',
    project: 'المشروع غير موجود.',
    // corporate memory (V2 Phase 4)
    mem_fields: 'اكتب العنوان والنص.',
    scope: 'اختر النطاق: الشركة أو مشروع.',
    type: 'اختر نوعًا مناسبًا من القائمة.',
    body: 'النص مطلوب، وحده الأقصى ٨٠٠٠ حرف.',
    tags: 'الوسوم طويلة جدًا (٢٠٠ حرف كحد أقصى).',
    certainty: 'اختر درجة اليقين من القائمة.',
    source: 'مصدر السجل غير صالح.',
    supersedes: 'لا يمكن أن يحل هذا السجل محل السجل المختار (ربما استُبدل أو أُلغي).',
    profile_exists: 'ملف الشركة موجود: اقترح عليه تعديلًا بدل سجل جديد.',
    profile_fixed: 'ملف الشركة لا يُلغى: اقترح عليه نسخة جديدة.',
    approver_only: 'هذا الإجراء للمعتمدين فقط.',
    not_pending: 'هذه النسخة ليست بانتظار الاعتماد (ربما اعتُمدت أو رُفضت للتو).',
    older: 'توجد نسخة أحدث معتمدة؛ لا تُعتمد نسخة أقدم منها.',
    retired: 'هذا السجل مستبدَل أو ملغى؛ لا يُعدّل.',
    already_mirrored: 'بدأ نسخ هذا السجل إلى GitHub، فلا يمكن إبقاؤه في مساحة العمل فقط. يمكن إلغاؤه.',
    mem_changed: 'تغيّر السجل للتو (ربما اعتُمد). حدّث الصفحة.',
    mirrored_keep: 'نُسخ هذا السجل إلى GitHub فلا يُحذف؛ يمكن إلغاؤه فيبقى للتاريخ.',
    has_memory: 'لهذا المشروع سجلات في ذاكرة الشركة، فلا يُحذف.',
    has_deals: 'لهذا المشروع معاملات مسجّلة، فلا يُحذف.',
    title: 'اكتب اسم المعاملة.',
    folder: 'اختر مجلدًا من داخل هذا المشروع.',
    date: 'التاريخ غير صالح.',
    closed: 'المعاملة مغلقة. أعد فتحها أولًا.',
    recorded: 'هذه المرحلة مسجّلة. ألغِ تسجيلها أولًا ثم احذفها.',
    too_many: 'بلغت المعاملة أقصى عدد من المراحل.',
    label: 'اكتب اسم المرحلة.',
    tags: 'خمسة وسوم على الأكثر.',
    sync_busy: 'تجري مزامنة الآن. حاول بعد دقيقة.',
    github_off: 'الربط مع GitHub غير مضبوط بعد.',
    storage: 'اختيار الحفظ غير صالح.',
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
    if ((m = hash.match(/^f\/(\d+)(?:\/(tasks|deals|chat|ai))?$/))) { navState('projects'); return showFolder(+m[1], m[2] === 'ai' ? 'tasks' : m[2] || 'files'); } // «ai»: links kept from before the assistant left
    if ((m = hash.match(/^search\/(.*)$/))) { navState('files'); return showSearch(safeDecode(m[1])); }
    if (hash === 'projects') { navState('projects'); return showProjects(); }
    if (hash === 'files') { navState('files'); return showFiles(); }
    if (hash === 'tasks') { navState('tasks'); return showTasks(); }
    if (hash === 'chats') { navState('chats'); return showChats(); }
    if ((m = hash.match(/^brain(?:\/(work|team|settings|system|[cr]\/[\w-]+))?$/))) { navState('brain'); return HQ.show(m[1] || ''); }
    if (hash === 'contacts') { navState('contacts'); return showContacts(); }
    if (hash === 'suppliers') { navState('suppliers'); return showSuppliers(); }
    if ((m = hash.match(/^suppliers\/(\d+)$/))) { navState('suppliers'); return showSupplier(+m[1]); }
    if ((m = hash.match(/^agenda(?:\/(day|week|month)\/(\d{4}-\d{2}-\d{2}))?$/))) { navState('agenda'); return showAgenda(m[1], m[2]); }
    if (hash === 'memory' || hash === 'memory/retired') { navState('memory'); return showMemory(hash === 'memory' ? 'list' : 'retired'); }
    if (hash === 'memory/queue') { navState('memory'); return showMemoryQueue(); }
    if ((m = hash.match(/^memory\/r\/([0-9A-Z]{26})$/))) { navState('memory'); return showMemoryRecord(m[1]); }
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
    view.sec = sec;
    nav.querySelectorAll('a[data-sec]').forEach(function (a) {
      if (a.getAttribute('data-sec') === sec) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
    });
    // on phones «المزيد» stands for the sections it holds
    var inMore = sec === 'contacts' || sec === 'suppliers' || sec === 'files' || sec === 'tasks' || (sec === 'chats' && HQ.on()) || sec === 'memory';
    if (inMore) navMore.setAttribute('aria-current', 'page'); else navMore.removeAttribute('aria-current');
  }
  /** The unread badge on Conversations and, on phones, on «المزيد» when that holds Conversations. */
  var unreadNow = 0;
  function setUnread(n) {
    unreadNow = n || 0;
    ['chats', 'more'].forEach(function (k) {
      var b = document.getElementById(k + 'Badge');
      b.hidden = !n || (k === 'more' && !HQ.on());
      b.textContent = n > 99 ? '+' + NUM.format(99) : NUM.format(n || 0);
      document.getElementById(k + 'Sr').textContent = !b.hidden ? '، ' + unreadText(n) : '';
    });
  }
  /** «رسالة غير مقروءة واحدة» / «رسالتان …» / «3 رسائل …» / «11 رسالة …» */
  function unreadText(n) {
    return n === 1 ? 'رسالة واحدة غير مقروءة' : n === 2 ? 'رسالتان غير مقروءتين' : NUM.format(n) + (n % 100 >= 3 && n % 100 <= 10 ? ' رسائل غير مقروءة' : ' رسالة غير مقروءة');
  }
  function unreadBadge(n) {
    return [h('span', { class: 'badge', 'aria-hidden': 'true' }, NUM.format(n)), h('span', { class: 'sr-only' }, unreadText(n))];
  }
  var navMore = document.getElementById('navMore');
  navMore.addEventListener('click', function () {
    sheet({ title: 'المزيد', body: [h('nav', { class: 'more-list', 'aria-label': 'أقسام أخرى' },
      HQ.on() ? h('a', { href: '#/chats', onclick: function () { dlg.close('link'); } }, icon('chat'), 'المحادثات', unreadNow ? unreadBadge(unreadNow) : null) : null,
      h('a', { href: '#/files', onclick: function () { dlg.close('link'); } }, icon('files'), 'الملفات'),
      h('a', { href: '#/tasks', onclick: function () { dlg.close('link'); } }, icon('list'), 'المهام'),
      h('a', { href: '#/suppliers', onclick: function () { dlg.close('link'); } }, icon('truck'), 'الموردون'),
      h('a', { href: '#/contacts', onclick: function () { dlg.close('link'); } }, icon('people'), 'جهات الاتصال'),
      h('a', { href: '#/memory', onclick: function () { dlg.close('link'); } }, icon('book'), 'ذاكرة الشركة'),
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
  var SEC_ICON = { projects: 'projects', files: 'files', tasks: 'list', chats: 'chat', contacts: 'people', suppliers: 'truck', agenda: 'calendar', memory: 'book', brain: 'brain' };
  function pageHead(title, sub, action) {
    var ic = SEC_ICON[view.sec];
    return h('div', { class: 'page-head' + (ic ? ' has-tile' : '') + (action ? ' with-action' : '') }, ic ? h('span', { class: 'tile t-' + view.sec, 'aria-hidden': 'true' }, icon(ic)) : null,
      h('div', { class: 'page-title' }, h('h1', null, title), sub ? h('p', { class: 'page-sub' }, sub) : null), action || null);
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
  /** Baghdad hour now (UTC+3 all year), for the greeting and the sky. */
  function baghdadHour() { return (new Date().getUTCHours() + 3) % 24; }
  function showHome() {
    loadingView(4);
    overview().then(live(function (d) {
      var unread = d.conversations.filter(function (c) { return c.unread > 0; }).slice(0, 5);
      var tasks = d.tasks.slice(0, 5);
      function stat(cls, href, ic, n, label) {
        return h('a', { class: 'stat ' + cls, href: href }, h('span', { class: 'stat-ic', 'aria-hidden': 'true' }, icon(ic)), h('span', { class: 'stat-txt' }, h('b', null, NUM.format(n)), h('span', null, label)));
      }
      render([
        hero(d.projects),
        HQ.homeCard(),
        h('div', { class: 'stats' },
          stat('t-projects', '#/projects', 'projects', d.projects.length, 'المشاريع'),
          stat('t-tasks', '#/tasks', 'list', d.tasks.length, 'المهام المفتوحة'),
          stat('t-chats' + (d.unread_total ? ' hot' : ''), '#/chats', 'chat', d.unread_total, 'غير المقروءة')),
        HQ.homeTeam(),
        h('div', { class: 'home-cols' },
          h('div', null, homeAlerts(), homeAgenda(d.agenda), homeMemory(d.memory)),
          h('div', null,
            sectionTitle('محادثات غير مقروءة', null, { href: '#/chats', label: 'كل المحادثات' }),
            unread.length ? h('ul', { class: 'list' }, unread.map(function (c) {
              return rowLink('#/f/' + c.project_id + '/chat', icon('chat', 'proj-ic'), c.project, lastLine(c), unreadBadge(c.unread));
            })) : h('p', { class: 'empty-inline' }, 'قرأت كل الرسائل.'),
            sectionTitle('مهام مفتوحة', d.tasks.length, d.tasks.length ? { href: '#/tasks', label: 'كل المهام' } : null),
            tasks.length ? h('ul', { class: 'list' }, tasks.map(function (t) {
              return rowLink('#/f/' + t.project_id + '/tasks', icon('list', 'proj-ic'), t.text, t.project + ' · ' + date(t.created_at));
            })) : h('p', { class: 'empty-inline' }, 'لا مهام مفتوحة.'))),
      ]);
    }), live(failView));
  }
  /** The greeting over the company's projects, drawn as a street of buildings under the sky of this hour in Baghdad. */
  function hero(projects) {
    var hour = baghdadHour(), sky = hour >= 6 && hour < 17 ? 'day' : hour >= 17 && hour < 19 ? 'dusk' : 'night';
    var today = new Date().toLocaleDateString('ar-IQ', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'Asia/Baghdad' });
    var street = h('ul', { class: 'street', 'aria-label': 'المشاريع' }, projects.map(function (p) {
      return h('li', null, h('a', { href: '#/f/' + p.id + '/tasks', title: p.name }, ABArt.building(p), h('span', { class: 'st-name' }, h('bdi', null, p.name)), h('span', { class: 'st-meta' }, projectState(p))));
    }));
    return h('section', { class: 'hero ' + sky, 'aria-label': 'الشركة اليوم' },
      h('span', { class: 'hero-orb', 'aria-hidden': 'true' }),
      h('div', { class: 'hero-head' }, h('h1', null, (hour < 12 ? 'صباح الخير' : 'مساء الخير') + '، ', h('bdi', null, HQ.name() || person(ME.email))), h('p', { class: 'page-sub' }, today)),
      projects.length ? [street, h('p', { class: 'hero-key' }, h('span', null, 'كل بناية مشروع: الشبابيك المضيئة مهام أُنجزت، والرافعة تعني مهام مفتوحة.'), h('a', { href: '#/projects' }, 'كل المشاريع'))]
        : h('p', { class: 'hero-key' }, h('span', null, 'لا توجد مشاريع بعد.'), h('a', { href: '#/projects' }, 'أنشئ أول مشروع')));
  }
  function projectState(p) {
    return !p.items ? 'لا مهام بعد' : p.open ? 'مفتوحة: ' + NUM.format(p.open) + ' من ' + NUM.format(p.items) : 'كل المهام مكتملة';
  }
  /** «يحتاج متابعة»: filled when it arrives; Home never waits for it, and shows nothing when nothing needs a look. */
  function homeAlerts() {
    var box = h('div');
    api('GET', 'alerts').then(function (d) {
      if (!d.alerts.length) return;
      add(box, [sectionTitle('يحتاج متابعة', d.alerts.length), alertList(d.alerts.slice(0, 4), true)]);
      if (d.alerts.length > 4) add(box, h('details', { class: 'done-list' }, h('summary', null, 'البقية (' + NUM.format(d.alerts.length - 4) + ')'), alertList(d.alerts.slice(4), true)));
    }, function () { /* the rest of Home is enough */ });
    return box;
  }

  // ---------------------------------------------------------------- projects
  function projectRow(p) {
    var done = p.items ? Math.round((p.items - p.open) / p.items * 100) : 0;
    return h('li', null, h('a', { class: 'main proj', href: '#/f/' + p.id }, h('span', { class: 'proj-bl', 'aria-hidden': 'true' }, ABArt.building(p)),
      h('span', { class: 'txt' }, h('span', { class: 'name' }, p.name), h('span', { class: 'meta' }, projectState(p)),
        p.items ? h('progress', { max: '100', value: String(done), 'aria-label': 'نسبة المهام المنجزة' }) : null), icon('chev')));
  }
  function showProjects() {
    loadingView(3);
    api('GET', 'projects').then(live(function (d) {
      render([
        pageHead('المشاريع'),
        searchBox(''),
        h('button', { class: 'btn block', type: 'button', onclick: newProject }, icon('plus'), 'مشروع جديد'),
        sectionTitle('كل المشاريع', d.projects.length),
        d.projects.length ? h('ul', { class: 'proj-grid' }, d.projects.map(projectRow)) : h('p', { class: 'empty' }, 'لا توجد مشاريع بعد. أنشئ أول مشروع.'),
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

  /** «أحدث الملفات», or the files of one category, or the unclassified ones. */
  function filesByIndex(files) {
    var pickSel = h('select', { class: 'view-pick', 'aria-label': 'عرض الملفات' },
      h('option', { value: '' }, 'أحدث الملفات'),
      h('option', { value: 'none' }, 'غير المصنّفة'),
      CATS.map(function (c) { return h('option', { value: c.key }, catLabel(c.key)); }));
    var box = h('div', null, recentList(files, ''));
    pickSel.addEventListener('change', function () {
      var v = pickSel.value;
      add(clear(box), skeleton(3));
      api('GET', 'files/recent' + (v ? '?category=' + encodeURIComponent(v) : '')).then(function (d) {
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
        h('span', { class: 'txt' }, h('bdi', { class: 'name' }, f.name), h('span', { class: 'meta' }, meta), f.description ? h('span', { class: 'meta' }, f.description) : null)),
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
      h('a', { href: '#/f/' + f.id + '/deals', 'aria-current': tab === 'deals' ? 'page' : null }, 'المعاملات'),
      h('a', { href: '#/f/' + f.id + '/chat', 'aria-current': tab === 'chat' ? 'page' : null }, 'المحادثة'));
    clear(app);
    app.classList.toggle('chat-mode', tab === 'chat');
    document.body.classList.toggle('in-chat', tab === 'chat');
    add(app, [crumbs, head, path.length === 1 && tab !== 'chat' ? briefButton(project) : null, tabs, tab === 'tasks' ? [projectAlerts(project), drawChecklist(project, items)] : tab === 'deals' ? drawDeals(project) : tab === 'chat' ? drawChat(project) : drawFiles(d)]);
    view.folderId = f.id;
    view.tab = tab;
    view.items = items;
    announce();
  }

  function projectAlerts(project) {
    var box = h('div');
    api('GET', 'alerts?project=' + project.id).then(function (d) { if (d.alerts.length) add(box, [alertList(d.alerts, false)]); }, function () { /* the checklist is enough */ });
    return box;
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
      var txt = h('span', { class: 'txt' }, h('bdi', { class: 'name' }, file.name), h('span', { class: 'meta' }, meta));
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
      h('p', { class: 'drop-hint' }, 'على الحاسوب: يمكنك أيضًا سحب الملفات وإفلاتها هنا، أو لصقها (Ctrl+V).'),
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
        h('p', { class: 'sheet-note' }, (file.category ? 'التصنيف: ' + catLabel(file.category) : 'غير مصنّف') + (file.description ? ' · ' + file.description : ''))],
      actions: [
        kind === 'pdf' ? { label: 'عرض', href: viewUrl(file), target: '_blank' } : kind ? { label: 'عرض', value: 'view' } : null,
        { label: 'تنزيل', cls: kind ? 'light' : '', href: API + 'files/' + file.id, download: true },
        { label: 'بطاقة الملف (التصنيف والوصف)', cls: 'light', value: 'card' },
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
  var CAT_DIR = {}, DIR_LABEL = { in: 'وارد', out: 'صادر', own: 'داخلي' };
  function catLabel(k) { return k && CAT[k] ? CAT[k] + (CAT_DIR[k] ? ' (' + DIR_LABEL[CAT_DIR[k]] + ')' : '') : ''; }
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
        finished(copied ? (copied === 1 && !skipped ? 'نُسخ الملف' : countLine('الملفات المنسوخة', copied, skipped)) : 'لم يُنسخ أي ملف.');
      });
    }).catch(oops);
  }
  function trashFiles(files) {
    if (!confirm('حذف ' + (files.length === 1 ? '«' + files[0].name + '»' : filesWord(files.length)) + '؟ ستُنقل إلى سلة المحذوفات، ويستطيع المدير استعادتها.')) return;
    seq(files, function (file) { return api('DELETE', 'files/' + file.id); }).then(function () { finished('نُقلت إلى سلة المحذوفات'); }, function (e) { toast(errText(e), true); refresh(); });
  }

  /** The index card fields for one file, several files, or a batch being uploaded (opts.upload):
   *  category and short description. read() gives only what was set. */
  function cardFields(files, opts) {
    var one = files && files.length === 1 ? files[0] : null;
    var many = !one && !opts.upload;
    var cat = h('select', { name: 'category' },
      many ? h('option', { value: '' }, 'دون تغيير') : null,
      opts.upload ? h('option', { value: 'auto' }, 'حسب اسم كل ملف') : null,
      h('option', { value: 'none' }, 'غير مصنّف'),
      CATS.map(function (c) { return h('option', { value: c.key }, catLabel(c.key)); }));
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
    var body = [
      h('label', null, 'التصنيف', cat), hint,
      h('label', null, 'وصف قصير (اختياري)', desc),
    ];
    function read() {
      var out = {};
      if (cat.value === 'none') out.category = null;
      else if (cat.value && cat.value !== 'auto') out.category = cat.value;
      var t = desc.value.trim();
      if (!many || t) out.description = t;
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

  // ---------------------------------------------------------------- transactions («المعاملات»)
  // One card for each line of work with a client. A step shows as done only when a person recorded it;
  // the page never works a step out from the files.
  /** A calendar date as words; the year is added when it is not this year. */
  function dealDay(d) {
    var o = { day: 'numeric', month: 'short', timeZone: 'UTC' };
    if (d.slice(0, 4) !== todayBgd().slice(0, 4)) o.year = 'numeric';
    try { return new Date(d + 'T00:00:00Z').toLocaleDateString('ar-IQ', o); } catch (e) { return d; }
  }
  // ---------------------------------------------------------------- project summary
  /** «ملخص المشروع»: a button under the project's name with the stage its files show; the text
   *  opens in a sheet. Nothing is drawn while a project has no summary. */
  function briefButton(project) {
    var box = h('div', { class: 'brief-slot' });
    api('GET', 'projects/' + project.id + '/brief').then(live(function (d) {
      var b = d.brief;
      if (!b) return;
      var stage = (ME.brief_stages || []).filter(function (s) { return s.key === b.stage; })[0];
      add(box, h('button', { class: 'brief-btn', type: 'button', onclick: function () { briefSheet(project, b, stage); } },
        h('span', { class: 'brief-title' }, 'ملخص المشروع'),
        stage ? h('span', { class: 'deal-stage' }, stage.label) : null,
        h('span', { class: 'brief-when' }, 'حُدّث ' + ago(b.updated_at))));
    }), function () {});
    return box;
  }
  function briefSheet(project, b, stage) {
    var out = [h('p', { class: 'sheet-note' }, (stage ? 'الحالة: ' + stage.label + ' · ' : '') + 'آخر تحديث ' + date(b.updated_at) + '. مكتوب من قراءة ملفات المشروع، وليس بديلاً عن سجل المعاملات.')], list = null;
    b.body.split('\n').forEach(function (l) {
      if (!l.trim()) { list = null; return; }
      if (l.indexOf('## ') === 0) { list = null; out.push(h('h3', { class: 'brief-h' }, l.slice(3))); }
      else if (l.indexOf('- ') === 0) { if (!list) { list = h('ul', { class: 'brief-list' }); out.push(list); } add(list, h('li', null, l.slice(2))); }
      else { list = null; out.push(h('p', { class: 'brief-p' }, l)); }
    });
    sheet({ title: 'ملخص ' + project.name, body: [h('div', { class: 'brief-body' }, out)], actions: [{ label: 'إغلاق' }] });
  }

  function drawDeals(project) {
    var box = h('div', { class: 'deals' }, h('p', { class: 'loading' }, 'جارٍ التحميل…'));
    var steps = ME.deal_steps || [];
    Promise.all([api('GET', 'projects/' + project.id + '/deals'), api('GET', 'folders/' + project.id)]).then(live(function (res) {
      var deals = res[0].deals, folders = res[1].folders;
      clear(box);
      add(box, h('div', { class: 'actions' }, h('button', { class: 'btn', type: 'button', onclick: function () { dealForm(project, null, folders); } }, icon('plus'), 'معاملة جديدة')));
      if (!deals.length) return add(box, h('p', { class: 'empty' }, 'لا معاملات بعد. أضف معاملة لكل عمل مع الزبون: المصعد، التكييف، الحريق…'));
      var seen = {};
      dealNames = [];
      deals.forEach(function (d) { [d.owner].concat(d.steps.map(function (x) { return x.owner; }), d.steps.map(function (x) { return x.by_name; })).forEach(function (n) { if (n && !seen[n]) { seen[n] = 1; dealNames.push(n); } }); });
      deals.forEach(function (d) { add(box, dealCard(project, d, steps, folders)); });
    }), live(function (e) { clear(box); add(box, h('p', { class: 'empty' }, errText(e))); }));
    return box;
  }
  var dealNames = []; // names already used in this project's transactions, offered while typing
  function dealCard(project, d, steps, folders) {
    var late = d.follow_up && d.follow_up < todayBgd();
    var sub = [d.ref ? 'مرجع ' + d.ref : null, d.owner ? 'المسؤول: ' + d.owner : null, d.folder_id && d.files ? 'الملفات: ' + NUM.format(d.files) : null].filter(Boolean).join(' · ');
    return h('section', { class: 'card deal' + (d.closed_at ? ' closed' : '') },
      h('div', { class: 'deal-head' },
        h('div', { class: 'deal-name' }, h('h2', null, d.title), sub ? h('span', { class: 'meta' }, h('bdi', null, sub)) : null),
        h('span', { class: 'deal-stage' + (d.closed_at ? ' off' : '') }, d.closed_at ? 'مغلقة' : d.stage || 'جديدة'),
        h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'تعديل المعاملة ' + d.title, onclick: function () { dealForm(project, d, folders); } }, icon('edit'))),
      h('ol', { class: 'deal-steps' }, d.steps.map(function (s, i) {
        var r = s.recorded_at ? s : null;
        var info = [s.owner ? 'المسؤول: ' + s.owner : null, r && r.by_name ? 'قام بها: ' + r.by_name : null, r && r.note ? r.note : null].filter(Boolean).join(' · ');
        return h('li', { class: r ? 'done' : null },
          h('button', { class: 'step-main', type: 'button', disabled: d.closed_at ? true : null, 'aria-label': s.label + (r ? '، مسجّلة' : '، غير مسجّلة'), onclick: function () { stepForm(d, s, r); } },
            h('span', { class: 'dot', 'aria-hidden': 'true' }, r ? '✓' : ''),
            h('span', { class: 'txt' }, h('span', { class: 'name' }, s.label), info ? h('span', { class: 'meta' }, info) : null,
              s.tags ? h('span', { class: 'deal-tags' }, s.tags.split(' ').map(function (t) { return h('span', { class: 'deal-tag' }, t); })) : null),
            r ? h('span', { class: 'when' }, r.on_date ? dealDay(r.on_date) : 'بلا تاريخ') : null),
          d.closed_at ? null : h('button', { class: 'icon-btn step-edit', type: 'button', 'aria-label': 'تعديل المرحلة ' + s.label, onclick: function () { itemForm(d, s, i); } }, icon('more')));
      })),
      d.closed_at ? null : h('button', { class: 'btn small light deal-add', type: 'button', onclick: function () { itemForm(d, null, -1); } }, icon('plus'), 'إضافة مرحلة'),
      d.folder_id ? h('a', { class: 'link deal-folder', href: '#/f/' + d.folder_id }, icon('folder'), 'ملفات المعاملة: ' + d.folder_name) : null,
      d.closed_at ? h('p', { class: 'sheet-note' }, 'أُغلقت ' + date(d.closed_at) + ' بواسطة ' + person(d.closed_by)) :
        h('div', { class: 'deal-next' + (late ? ' late' : '') },
          h('span', null, d.follow_up ? (late ? 'فات موعد المتابعة: ' : 'المتابعة القادمة: ') + dealDay(d.follow_up) : 'المتابعة القادمة: غير محددة'),
          h('button', { class: 'btn small', type: 'button', onclick: function () { followForm(d); } }, d.follow_up ? 'تغيير' : 'حدّد موعدًا')));
  }
  function nameList(id) { return h('datalist', { id: id }, dealNames.map(function (n) { return h('option', { value: n }); })); }
  /** A step of the transaction's own list: its name, who is responsible, tags, its place, or removing it. s = null adds one. */
  function itemForm(d, s, i) {
    var label = h('input', { type: 'text', name: 'label', maxlength: '60', required: true, autocomplete: 'off', placeholder: 'مثل: زيارة الموقع', value: s ? s.label : '' });
    var owner = h('input', { type: 'text', name: 'owner', maxlength: '60', autocomplete: 'off', list: 'dealNamesA', placeholder: 'اسم الموظف', value: s ? s.owner : '' });
    var tags = h('input', { type: 'text', name: 'tags', maxlength: '140', autocomplete: 'off', placeholder: '#عاجل #مالية', value: s ? s.tags : '' });
    sheet({ title: s ? 'تعديل المرحلة' : 'مرحلة جديدة', noFocus: !!s,
      body: [h('label', null, 'اسم المرحلة', label), h('label', null, 'المسؤول عنها', owner, nameList('dealNamesA')), h('label', null, 'وسوم (حتى خمسة)', tags),
        s && s.recorded_at ? h('p', { class: 'sheet-note' }, 'هذه المرحلة مسجّلة. لحذفها ألغِ تسجيلها أولًا.') : null],
      actions: [{ label: 'حفظ', value: 'ok', submit: true },
        s && i > 0 ? { label: 'تحريك للأعلى', cls: 'light', value: 'up' } : null,
        s && i < d.steps.length - 1 ? { label: 'تحريك للأسفل', cls: 'light', value: 'down' } : null,
        s && !s.recorded_at ? { label: 'حذف المرحلة', cls: 'danger', value: 'delete' } : null,
        { label: 'إلغاء', cls: 'light', value: '' }] }).then(function (v) {
      var b = { label: label.value.trim(), owner: owner.value.trim(), tags: tags.value.trim() };
      if (v === 'ok') { if (b.label) dealSave(s ? api('PATCH', 'deals/' + d.id + '/steps/' + s.id, b) : api('POST', 'deals/' + d.id + '/steps', b)); }
      else if (v === 'up' || v === 'down') dealSave(api('PATCH', 'deals/' + d.id + '/steps/' + s.id, { move: v }));
      else if (v === 'delete' && confirm('حذف المرحلة «' + s.label + '» من هذه المعاملة؟')) dealSave(api('DELETE', 'deals/' + d.id + '/steps/' + s.id));
    });
  }
  function dealSave(p) { p.then(function () { refresh(); }, function (e) { toast(errText(e), true); }); }
  function dealForm(project, d, folders) {
    var title = h('input', { type: 'text', name: 'title', maxlength: '80', required: true, autocomplete: 'off', placeholder: 'مثل: المصعد', value: d ? d.title : '' });
    var ref = h('input', { type: 'text', name: 'ref', maxlength: '40', autocomplete: 'off', dir: 'auto', value: d ? d.ref : '' });
    var owner = h('input', { type: 'text', name: 'owner', maxlength: '60', autocomplete: 'off', list: 'dealNamesB', placeholder: 'اسم الموظف', value: d ? d.owner : '' });
    var folder = h('select', { name: 'folder' }, h('option', { value: '' }, 'بلا مجلد'),
      folders.map(function (f) { return h('option', { value: String(f.id), selected: d && d.folder_id === f.id ? true : null }, f.name); }));
    if (d && d.folder_id && !folders.some(function (f) { return f.id === d.folder_id; })) add(folder, h('option', { value: String(d.folder_id), selected: true }, d.folder_name));
    sheet({ title: d ? 'تعديل المعاملة' : 'معاملة جديدة', noFocus: !!d,
      body: [h('label', null, 'اسم المعاملة', title), h('label', null, 'رقم المرجع المكتوب على العرض (إن وُجد)', ref), h('label', null, 'المسؤول عن المعاملة', owner, nameList('dealNamesB')), h('label', null, 'مجلد أوراقها في المشروع', folder),
        d ? null : h('p', { class: 'sheet-note' }, 'تبدأ المعاملة بالمراحل المقترحة، وتستطيع بعدها تسمية أي مرحلة أو حذفها أو إضافة غيرها.'),
        d ? h('p', { class: 'sheet-note' }, 'آخر تعديل ' + date(d.updated_at) + ' بواسطة ' + person(d.updated_by)) : null],
      actions: [{ label: 'حفظ', value: 'ok', submit: true },
        d ? { label: d.closed_at ? 'إعادة فتح المعاملة' : 'إغلاق المعاملة', cls: 'light', value: 'close' } : null,
        d && ME.admin ? { label: 'حذف المعاملة', cls: 'danger', value: 'delete' } : null,
        { label: 'إلغاء', cls: 'light', value: '' }] }).then(function (v) {
      if (v === 'ok') {
        var b = { title: title.value.trim(), ref: ref.value.trim(), owner: owner.value.trim(), folder_id: folder.value ? Number(folder.value) : null };
        if (!b.title) return;
        dealSave(d ? api('PATCH', 'deals/' + d.id, b) : api('POST', 'projects/' + project.id + '/deals', b));
      } else if (v === 'close') {
        if (!d.closed_at && !confirm('إغلاق هذه المعاملة؟ تبقى محفوظة ويمكن إعادة فتحها.')) return;
        dealSave(api('PATCH', 'deals/' + d.id, { closed: !d.closed_at }));
      } else if (v === 'delete') {
        if (!confirm('حذف المعاملة «' + d.title + '» وكل مراحلها نهائيًا؟')) return;
        dealSave(api('DELETE', 'deals/' + d.id));
      }
    });
  }
  function stepForm(d, s, r) {
    var day = h('input', { type: 'date', name: 'on_date', max: todayBgd(), value: r ? r.on_date || '' : todayBgd() });
    var who = h('input', { type: 'text', name: 'by_name', maxlength: '60', autocomplete: 'off', list: 'dealNamesC', placeholder: 'اسم من قام بها', value: r ? r.by_name : s.owner || '' });
    var note = h('textarea', { name: 'note', maxlength: '300' });
    note.value = r ? r.note : '';
    sheet({ title: s.label, noFocus: true,
      body: [h('p', { class: 'sheet-note' }, 'سجّل الخطوة فقط إذا حدثت فعلًا.'), h('label', null, 'تاريخ حدوثها (اتركه فارغًا إن لم يُعرف)', day), h('label', null, 'من قام بها', who, nameList('dealNamesC')), h('label', null, 'ملاحظة', note),
        r ? h('p', { class: 'sheet-note' }, 'سجّلها ' + person(r.recorded_by) + ' في ' + date(r.recorded_at)) : null],
      actions: [{ label: r ? 'حفظ التعديل' : 'تسجيل الخطوة', value: 'ok', submit: true },
        r ? { label: 'إلغاء تسجيل الخطوة', cls: 'danger', value: 'clear' } : null,
        { label: 'إلغاء', cls: 'light', value: '' }] }).then(function (v) {
      if (v === 'ok') dealSave(api('PUT', 'deals/' + d.id + '/steps/' + s.id + '/record', { on_date: day.value || null, by_name: who.value.trim(), note: note.value.trim() }));
      else if (v === 'clear' && confirm('إلغاء تسجيل «' + s.label + '»؟')) dealSave(api('DELETE', 'deals/' + d.id + '/steps/' + s.id + '/record'));
    });
  }
  function followForm(d) {
    var day = h('input', { type: 'date', name: 'follow_up', min: todayBgd(), value: d.follow_up || '' });
    sheet({ title: 'موعد المتابعة القادم', body: [h('label', null, 'التاريخ', day)],
      actions: [{ label: 'حفظ', value: 'ok', submit: true }, d.follow_up ? { label: 'بلا موعد', cls: 'light', value: 'none' } : null, { label: 'إلغاء', cls: 'light', value: '' }] }).then(function (v) {
      if (v === 'ok' && day.value) dealSave(api('PATCH', 'deals/' + d.id, { follow_up: day.value }));
      else if (v === 'none') dealSave(api('PATCH', 'deals/' + d.id, { follow_up: null }));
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
      if (r.ms >= 800 && blob.size && c.onVoice) { c.onVoice(blob, r.ms); return; } // dictation to the company brain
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
    if (chat === r.c || r.c.onVoice) showRecordBar(r.c, false);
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
          h('div', { class: 'saved-acts' },
            isVoice(m) ? null : h('button', { class: 'link', type: 'button', onclick: function () { dlg.close('link'); setTimeout(function () { memFromMessage(c, m); }, 0); } }, 'حفظ في ذاكرة الشركة'),
            h('button', { class: 'link', type: 'button', onclick: function () {
              toggleStar(m).then(function (item) { if (item) li.remove(); });
            } }, 'إلغاء الحفظ')));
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
    batch.label = h('span', { class: 'up-card-txt' }, 'التصنيف: حسب اسم كل ملف');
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
        var ix = it.batch.index, b = { ids: [it.fileId] };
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
        (ix.description ? ' · ' + ix.description : '');
      var ids = batch.items.filter(function (i) { return i.state === 'done' && i.fileId; }).map(function (i) { return i.fileId; });
      if (!ids.length) return;
      var b = {};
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
  // desktop: paste files or screenshots (Ctrl+V) into the open folder. Plain text pastes are left alone.
  document.addEventListener('paste', function (e) {
    if (!(view.folderId && view.tab === 'files') || document.querySelector('dialog[open]')) return;
    var cd = e.clipboardData;
    if (!cd) return;
    var files = Array.prototype.slice.call(cd.files || []).filter(function (f) { return f.size; });
    if (!files.length) return;
    e.preventDefault();
    enqueue(files, view.folderId);
  });
  function hasFiles(e) { return e.dataTransfer && Array.prototype.indexOf.call(e.dataTransfer.types || [], 'Files') >= 0; }

  // close the top menu when tapping elsewhere
  document.addEventListener('click', function (e) {
    var m = document.querySelector('details.menu');
    if (m && m.open && !m.contains(e.target)) m.open = false;
  });

  // ---------------------------------------------------------------- the brain's text, and what needs attention
  // Everything an assistant writes is shown as text (never HTML). Lines starting "## " become
  // headings, "- " list items; lines starting "اقتراح:" are marked as suggestions.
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
  function time(iso) { try { return new Date(iso).toLocaleTimeString('ar-IQ', { hour: 'numeric', minute: '2-digit' }); } catch (e) { return ''; } }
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
  /** What the records say needs attention (api/workspace-alerts.js): plain rules, no AI. */
  var ALERT = {
    deadline_passed: function (a) { return 'مواعيد فات تاريخها، تأكّد من إنجازها: ' + NUM.format(a.count); },
    waiting: function (a) { return 'بانتظار معلومة أو رد: ' + NUM.format(a.count); },
    open_long: function (a) { return 'مهام بلا تحديث منذ ' + NUM.format(a.days) + ' يومًا أو أكثر: ' + NUM.format(a.count); },
    quiet: function (a) { return 'لا نشاط منذ ' + NUM.format(a.days) + ' يومًا'; },
  };
  function alertList(alerts, withProject) {
    return h('ul', { class: 'list alerts' }, alerts.filter(function (a) { return ALERT[a.type]; }).map(function (a) {
      var items = (a.items || []).slice(0, 3);
      var inner = h('span', { class: 'txt' },
        withProject ? h('span', { class: 'name' }, a.project) : null,
        h('span', { class: withProject ? 'meta' : 'name' }, ALERT[a.type](a)),
        items.length ? h('span', { class: 'meta items' }, items.map(function (t) { return h('bdi', null, '«' + t + '»'); })) : null);
      return h('li', { class: 'alert ' + a.type }, withProject
        ? h('a', { class: 'main', href: '#/f/' + a.project_id + '/tasks' }, icon('alert', 'alert-ic'), inner, icon('chev'))
        : h('div', { class: 'main' }, icon('alert', 'alert-ic'), inner));
    }));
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

  function contactPhone(phone) {
    var digits = phone.replace(/[٠-٩۰-۹]/g, function (n) { return n.charCodeAt(0) & 15; });
    var raw = digits.replace(/[^0-9]/g, '');
    var international = raw.replace(/^00/, '').replace(/^07(\d{9})$/, '9647$1');
    var dial = (digits.trim().startsWith('+') ? '+' : '') + raw;
    sheet({ title: phone, actions: [
      raw && { label: 'اتصال GSM', href: 'tel:' + dial },
      international && { label: 'واتساب', href: 'https://wa.me/' + international, target: '_blank' },
      { label: 'نسخ الرقم', value: 'copy' }, { label: 'إغلاق', cls: 'light' }
    ] }).then(async function (v) {
      if (v !== 'copy') return;
      try { await navigator.clipboard.writeText(phone); toast('تم نسخ الرقم'); }
      catch (_) { sheet({ title: 'انسخ الرقم', body: h('input', { readonly:true, value:phone, dir:'ltr', onfocus:function () { this.select(); } }), actions:[{label:'إغلاق'}] }); }
    });
  }

  function showContacts() {
    loadingView(3);
    Promise.all([api('GET','contacts'), projectList()]).then(live(function (data) {
      var projects = data[1], list = h('div');
      var search = h('input', { type:'search', placeholder:'بحث بالاسم أو الرقم أو الإيميل', oninput:draw });
      var filter = h('select', { class:'view-pick', 'aria-label':'المشروع', onchange:draw },
        h('option',{value:''},'كل المشاريع'), projects.map(function (p) { return h('option',{value:p.id},p.name); }));
      function edit(c) {
        var fields = {}, boxes = [];
        function field(key,label,max,type) {
          fields[key] = h(key === 'note' ? 'textarea' : 'input', { type:type, dir:type ? 'ltr' : 'auto', maxlength:max, value:c[key] || '' });
          return h('label',null,label,fields[key]);
        }
        sheet({ title:c.id ? 'تعديل جهة الاتصال' : 'إضافة جهة اتصال', body:[
          field('name','الاسم',160),field('phone','رقم الهاتف',64,'tel'),field('email','الإيميل',320,'email'),field('note','ملاحظة',2000),
          projects.length ? h('fieldset',null,h('legend',null,'المشاريع'),projects.map(function (p) {
            var box = h('input',{type:'checkbox',value:p.id,checked:c.projects.includes(p.id)});
            boxes.push(box);
            return h('label',null,box,' ',p.name);
          })) : null
        ], actions:[{label:'حفظ',value:'save',submit:true},{label:'إلغاء',cls:'light'},
          c.id && {label:'حذف',value:'delete',cls:'danger'}] }).then(function (v) {
          if (v === 'delete') return confirmSheet('حذف جهة الاتصال', 'حذف ' + (c.name || c.phone || 'هذه الجهة') + ' للجميع؟','حذف').then(function (yes) {
            if (yes) return api('DELETE','contacts/'+c.id).then(route);
          });
          if (v !== 'save') return;
          var body = {projects:boxes.filter(function (b) { return b.checked; }).map(function (b) { return Number(b.value); })};
          Object.keys(fields).forEach(function (k) { body[k] = fields[k].value; });
          return api(c.id ? 'PATCH':'POST', c.id ? 'contacts/'+c.id:'contacts',body).then(route);
        }).catch(oops);
      }
      function draw() {
        clear(list);
        data[0].contacts.forEach(function (c) {
          if (filter.value && !c.projects.includes(Number(filter.value))) return;
          if (![c.name,c.phone,c.email].join(' ').toLowerCase().includes(search.value.trim().toLowerCase())) return;
          var names = projects.filter(function (p) { return c.projects.includes(p.id); }).map(function (p) { return p.name; });
          add(list,h('article',{class:'contact-card'},
            h('button',{class:'btn light small',onclick:function () { edit(c); }},'تعديل'),
            h('strong',null,c.name || 'بدون اسم'),
            c.phone && h('button',{class:'btn light',dir:'ltr',onclick:function () { contactPhone(c.phone); }},c.phone),
            c.email && h('div',{dir:'auto'},c.email),
            names.length ? h('small',null,names.join('، ')) : null,
            c.note && h('p',{dir:'auto'},c.note)));
        });
        if (!list.children.length) add(list,h('p',{class:'empty'},'لا توجد جهات اتصال.'));
      }
      render([h('h1',null,'جهات الاتصال'),h('button',{class:'btn',onclick:function () { edit({projects:filter.value ? [Number(filter.value)] : []}); }},'+ إضافة جهة اتصال'),search,filter,list]);
      draw();
    }),live(failView));
  }

  /* ---------- suppliers («الموردون»): a profile for each supplier and what was exchanged with it ---------- */
  function supMeta(list, key) { return ((ME.suppliers || {})[list] || []).filter(function (x) { return x.key === key; })[0] || null; }
  function supState(sp) {
    var st = supMeta('states', sp.state);
    return h('span', { class: 'sup-state s-' + sp.state }, st ? st.label : '');
  }
  function supTags(tags) {
    return tags ? h('span', { class: 'deal-tags' }, tags.split(' ').map(function (t) { return h('span', { class: 'deal-tag' }, t); })) : null;
  }
  function showSuppliers() {
    loadingView(4);
    Promise.all([api('GET', 'suppliers'), projectList()]).then(live(function (data) {
      var all = data[0].suppliers, projects = data[1], list = h('div', { class: 'sup-list' });
      var search = h('input', { type: 'search', class: 'sup-search', placeholder: 'بحث بالاسم أو ما يجهّزه أو الوسم', 'aria-label': 'بحث في الموردين', oninput: draw });
      var byProject = h('select', { class: 'view-pick', 'aria-label': 'المشروع', onchange: draw },
        h('option', { value: '' }, 'كل المشاريع'), projects.map(function (p) { return h('option', { value: p.id }, p.name); }));
      var byState = h('select', { class: 'view-pick', 'aria-label': 'الحالة', onchange: draw },
        h('option', { value: '' }, 'كل الحالات'), ((ME.suppliers || {}).states || []).map(function (x) { return h('option', { value: x.key }, x.label); }));
      var order = { waiting: 0, offered: 1, replied: 2, bounced: 3, declined: 4, none: 5 };
      function draw() {
        clear(list);
        var q = search.value.trim().toLowerCase();
        all.filter(function (sp) {
          if (byProject.value && sp.projects.indexOf(Number(byProject.value)) < 0) return false;
          if (byState.value && sp.state !== byState.value) return false;
          return !q || [sp.name, sp.supplies, sp.tags, sp.country, sp.city, sp.person].join(' ').toLowerCase().indexOf(q) >= 0;
        }).sort(function (a, b) { return order[a.state] - order[b.state] || (b.last || '').localeCompare(a.last || '') || a.name.localeCompare(b.name, 'ar'); })
          .forEach(function (sp) {
            var mark = sp.mark && supMeta('marks', sp.mark);
            var place = [sp.city, sp.country].filter(Boolean).join('، ');
            var sub = [place, sp.requests ? 'طلبات: ' + NUM.format(sp.requests) : null, sp.offers ? 'عروض: ' + NUM.format(sp.offers) : null, sp.last ? 'آخر مراسلة ' + dealDay(sp.last) : null].filter(Boolean).join(' · ');
            add(list, h('a', { class: 'card sup-card', href: '#/suppliers/' + sp.id },
              h('span', { class: 'sup-top' }, h('strong', null, sp.name), supState(sp)),
              sp.supplies ? h('span', { class: 'sup-what' }, sp.supplies) : null,
              sp.state === 'waiting' ? h('span', { class: 'sup-wait' }, 'ننتظر رده على: ' + sp.waiting.join('، ')) : null,
              sub ? h('span', { class: 'meta' }, sub) : null,
              mark || sp.tags ? h('span', { class: 'deal-tags' }, mark ? h('span', { class: 'deal-tag sup-mark m-' + sp.mark }, mark.label) : null,
                sp.tags ? sp.tags.split(' ').map(function (t) { return h('span', { class: 'deal-tag' }, t); }) : null) : null));
          });
        if (!list.children.length) add(list, h('p', { class: 'empty' }, all.length ? 'لا مورد يطابق البحث.' : 'لا موردين بعد. أضف أول مورد، ثم سجّل ما أرسلته له وما وصل منه.'));
      }
      render([h('h1', null, 'الموردون'),
        h('div', { class: 'actions' }, h('button', { class: 'btn', type: 'button', onclick: function () { supplierForm(null); } }, icon('plus'), 'مورد جديد')),
        search, h('div', { class: 'sup-filters' }, byState, byProject), list]);
      draw();
    }), live(failView));
  }
  function showSupplier(id) {
    loadingView(4);
    Promise.all([api('GET', 'suppliers/' + id), projectList()]).then(live(function (data) {
      var sp = data[0].supplier, log = data[0].log, projects = data[1];
      var mark = sp.mark && supMeta('marks', sp.mark);
      var place = [sp.city, sp.country].filter(Boolean).join('، ');
      var rows = [sp.supplies ? ['يجهّز', sp.supplies] : null, place ? ['المكان', place] : null, sp.person ? ['الشخص المسؤول', sp.person] : null].filter(Boolean);
      render([
        h('p', { class: 'crumbs' }, h('a', { href: '#/suppliers' }, 'الموردون')),
        h('section', { class: 'card sup-profile' },
          h('div', { class: 'deal-head' }, h('div', { class: 'deal-name' }, h('h1', null, sp.name)), supState(sp),
            h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'تعديل بيانات المورد', onclick: function () { supplierForm(sp); } }, icon('edit'))),
          rows.length ? h('dl', { class: 'sup-facts' }, rows.map(function (r) { return [h('dt', null, r[0]), h('dd', null, r[1])]; })) : null,
          mark || sp.tags ? h('span', { class: 'deal-tags' }, mark ? h('span', { class: 'deal-tag sup-mark m-' + sp.mark }, mark.label) : null,
            sp.tags ? sp.tags.split(' ').map(function (t) { return h('span', { class: 'deal-tag' }, t); }) : null) : null,
          h('div', { class: 'sup-reach' },
            sp.phone ? h('button', { class: 'btn light', type: 'button', dir: 'ltr', onclick: function () { contactPhone(sp.phone); } }, sp.phone) : null,
            sp.email ? h('a', { class: 'btn light', dir: 'ltr', href: 'mailto:' + sp.email }, sp.email) : null,
            sp.website ? h('a', { class: 'btn light', dir: 'ltr', href: sp.website, target: '_blank', rel: 'noopener noreferrer' }, sp.website.replace(/^https:\/\//, '')) : null),
          sp.note ? h('p', { class: 'sup-note', dir: 'auto' }, sp.note) : null,
          sp.state === 'waiting' ? h('p', { class: 'deal-next late' }, 'ننتظر رده على: ' + sp.waiting.join('، ')) : null),
        h('div', { class: 'sup-log-head' }, h('h2', null, 'سجل المراسلات'),
          h('button', { class: 'btn', type: 'button', onclick: function () { entryForm(sp, projects); } }, icon('plus'), 'تسجيل مراسلة')),
        log.length ? h('ol', { class: 'sup-log' }, log.map(function (e) {
          var k = supMeta('kinds', e.kind);
          return h('li', { class: 'card d-' + (k ? k.dir : '') },
            h('span', { class: 'sup-top' }, h('strong', null, k ? k.label : e.kind), h('span', { class: 'when' }, dealDay(e.on_date))),
            h('span', { class: 'sup-what' }, e.subject),
            e.project_name ? h('a', { class: 'meta', href: '#/f/' + e.project_id }, 'المشروع: ' + e.project_name) : null,
            e.note ? h('span', { class: 'sup-note', dir: 'auto' }, e.note) : null,
            h('span', { class: 'meta' }, 'سجّلها ' + person(e.created_by)),
            ME.admin ? h('button', { class: 'btn light small', type: 'button', onclick: function () {
              confirmSheet('حذف من السجل', 'حذف هذه المراسلة من سجل ' + sp.name + '؟', 'حذف').then(function (yes) {
                if (yes) return api('DELETE', 'suppliers/' + sp.id + '/log/' + e.id).then(route);
              }).catch(oops);
            } }, 'حذف') : null);
        })) : h('p', { class: 'empty' }, 'لا مراسلات مسجّلة. سجّل طلب التسعير عند إرساله والعرض عند وصوله.')
      ]);
    }), live(failView));
  }
  function supplierForm(sp) {
    var f = {};
    function field(key, label, max, opts) {
      opts = opts || {};
      f[key] = h(opts.area ? 'textarea' : 'input', { type: opts.type || 'text', name: key, maxlength: String(max), autocomplete: 'off', dir: opts.ltr ? 'ltr' : 'auto', placeholder: opts.hint || '', value: sp ? sp[key] || '' : '', required: key === 'name' ? true : null });
      return h('label', null, label, f[key]);
    }
    var mark = h('select', { name: 'mark' }, ((ME.suppliers || {}).marks || []).map(function (x) { return h('option', { value: x.key, selected: sp && sp.mark === x.key ? true : null }, x.label); }));
    sheet({ title: sp ? 'تعديل بيانات المورد' : 'مورد جديد', noFocus: !!sp, body: [
      field('name', 'اسم المورد أو الشركة', 120), field('supplies', 'ماذا يجهّز', 200, { hint: 'مثل: مراوح ودكت، مصاعد، VRF' }),
      field('tags', 'وسوم (حتى خمسة)', 140, { hint: '#تكييف #تركيا' }),
      field('country', 'البلد', 40), field('city', 'المدينة', 60), field('person', 'الشخص المسؤول عندهم', 80),
      field('phone', 'الهاتف', 64, { type: 'tel', ltr: true }), field('email', 'الإيميل', 200, { type: 'email', ltr: true }), field('website', 'الموقع', 200, { ltr: true }),
      h('label', null, 'التقييم', mark), field('note', 'ملاحظات (بلا أسعار)', 1000, { area: true })
    ], actions: [{ label: 'حفظ', value: 'ok', submit: true }, { label: 'إلغاء', cls: 'light', value: '' },
      sp && ME.admin ? { label: 'حذف المورد', cls: 'danger', value: 'delete' } : null] }).then(function (v) {
      if (v === 'delete') return confirmSheet('حذف المورد', 'حذف ' + sp.name + ' مع سجل مراسلاته كله؟', 'حذف').then(function (yes) {
        if (yes) return api('DELETE', 'suppliers/' + sp.id).then(function () { location.hash = '#/suppliers'; });
      });
      if (v !== 'ok') return;
      var b = { mark: mark.value };
      Object.keys(f).forEach(function (k) { b[k] = f[k].value.trim(); });
      if (!b.name) return;
      return (sp ? api('PATCH', 'suppliers/' + sp.id, b) : api('POST', 'suppliers', b)).then(function (d) {
        if (sp) route(); else location.hash = '#/suppliers/' + d.id;
      });
    }).catch(oops);
  }
  function entryForm(sp, projects) {
    var kind = h('select', { name: 'kind' }, ((ME.suppliers || {}).kinds || []).map(function (x) { return h('option', { value: x.key }, x.label); }));
    var subject = h('input', { type: 'text', name: 'subject', maxlength: '120', required: true, autocomplete: 'off', list: 'supSubjects', placeholder: 'مثل: مراوح الدكت' });
    var on = h('input', { type: 'date', name: 'on_date', required: true, value: todayBgd() });
    var project = h('select', { name: 'project' }, h('option', { value: '' }, 'بلا مشروع'), projects.map(function (p) { return h('option', { value: p.id }, p.name); }));
    var note = h('textarea', { name: 'note', maxlength: '500', dir: 'auto', placeholder: 'بلا أسعار' });
    sheet({ title: 'تسجيل مراسلة مع ' + sp.name, body: [
      h('label', null, 'النوع', kind),
      h('label', null, 'الموضوع (على ماذا)', subject, h('datalist', { id: 'supSubjects' }, sp.waiting.map(function (w) { return h('option', { value: w }); }))),
      h('label', null, 'التاريخ', on), h('label', null, 'المشروع', project), h('label', null, 'ملاحظة', note),
      h('p', { class: 'sheet-note' }, 'اكتب الموضوع نفسه عند تسجيل العرض حتى يُغلق انتظار الرد على ذلك الطلب.')
    ], actions: [{ label: 'حفظ', value: 'ok', submit: true }, { label: 'إلغاء', cls: 'light', value: '' }] }).then(function (v) {
      if (v !== 'ok' || !subject.value.trim()) return;
      return api('POST', 'suppliers/' + sp.id + '/log', { kind: kind.value, subject: subject.value.trim(), on_date: on.value, project_id: project.value || null, note: note.value.trim() }).then(route);
    }).catch(oops);
  }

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
      pageHead('أجندة الشركة', 'الأوقات بتوقيت بغداد' + (LOCAL_DIFFERS ? '، ويظهر وقتك المحلي أيضًا' : ''),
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
    // the next seven days, grouped by day (brief D1)
    var week = (a.week || []).filter(function (e) { return !a.reminders.some(function (r) { return r.id === e.id; }); });
    if (week.length) {
      out.push(sectionTitle('الأيام السبعة القادمة', week.length, { href: '#/agenda', label: 'الأجندة' }));
      var days = [];
      week.forEach(function (e) { var d = e.all_day ? e.start_date : bgdDate(e.start_at); if (!days.length || days[days.length - 1].d !== d) days.push({ d: d, list: [] }); days[days.length - 1].list.push(e); });
      days.forEach(function (g) { out.push(h('p', { class: 'ag-day home-day' }, h('a', { href: '#/agenda/day/' + g.d }, dLabel(g.d)))); out.push(h('ul', { class: 'list ag-list' }, g.list.map(eventRow))); });
    }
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

  // ---------------------------------------------------------------- corporate memory (V2 Phase 4)
  // #/memory (approved records), #/memory/queue (approvals and my drafts), #/memory/r/<uid> (one record).
  // Every member reads and proposes; approvers (MEMORY_APPROVER_EMAILS on the server) approve, reject,
  // retire and save straight as approved. Approved records go to the private GitHub repository unless
  // kept in the workspace only. Nothing here is AI.
  var MEM = { scope: '', type: '', q: '' };
  var CERT_HINT = 'درجة اليقين تصف المحتوى نفسه: هل هو حقيقة مؤكدة أم قرار أم اقتراح…';
  var GITHUB_WARN = 'يُنسخ السجل المعتمد إلى مستودع GitHub الخاص بالشركة. يحتفظ GitHub بكل نسخة سابقة من الملف حتى بعد حذفه، فلا تكتب فيه معلومات شخصية أو ما قد يلزم حذفه لاحقًا: اختر لهذه «في مساحة العمل فقط».';
  function memMeta() { return ME.memory || { company_types: [], project_types: [], certainty: [], approver: false, mirror: null }; }
  function memTypeLabel(scope, key) {
    var list = scope === 'project' ? memMeta().project_types : memMeta().company_types;
    var t = list.filter(function (x) { return x.key === key; })[0];
    return t ? t.label : key;
  }
  function certLabel(key) { var c = memMeta().certainty.filter(function (x) { return x.key === key; })[0]; return c ? c.label : key; }
  var SYNC_LABEL = { queued: 'بانتظار المزامنة', failed: 'فشلت المزامنة', blocked: 'محجوب: يحتاج مراجعة', drift: 'تعديل خارج مساحة العمل' };
  var VSTATUS = { draft: 'مسودة', pending: 'بانتظار الاعتماد', approved: 'معتمد', rejected: 'مرفوض' };
  function memRowMeta(r) {
    return [memTypeLabel(r.scope, r.type), r.scope === 'project' ? (r.project || 'مشروع') : 'الشركة', certLabel(r.certainty), date(r.updated_at || r.created_at)].join(' · ');
  }
  function memTags(r) {
    var out = [];
    if (r.status === 'superseded') out.push(h('span', { class: 'tag' }, 'مستبدَل'));
    if (r.status === 'obsolete') out.push(h('span', { class: 'tag' }, 'ملغى'));
    if (r.pending) out.push(h('span', { class: 'tag' }, 'تعديل بانتظار الاعتماد'));
    if (r.storage === 'workspace') out.push(h('span', { class: 'tag' }, 'في مساحة العمل فقط'));
    if (r.sync_state && SYNC_LABEL[r.sync_state]) out.push(h('span', { class: 'tag warn' }, SYNC_LABEL[r.sync_state]));
    return out.length ? h('span', { class: 'mem-tags' }, out) : null;
  }
  function memTabs(cur, pending) {
    var tab = function (href, key, label, extra) { return h('a', { href: href, 'aria-current': cur === key ? 'page' : null }, label, extra || null); };
    return h('nav', { class: 'tabs tabs-3', 'aria-label': 'أقسام الذاكرة' },
      tab('#/memory', 'list', 'المعتمدة'),
      tab('#/memory/queue', 'queue', 'بانتظار الاعتماد', pending ? h('span', { class: 'count-pill' }, NUM.format(pending)) : null),
      tab('#/memory/retired', 'retired', 'السابقة'));
  }

  function showMemory(which) {
    loadingView(4);
    var qs = [];
    if (which === 'retired') qs.push('status=retired');
    if (MEM.scope === 'company') qs.push('scope=company');
    else if (MEM.scope) qs.push('scope=project', 'project_id=' + encodeURIComponent(MEM.scope));
    if (MEM.type) qs.push('type=' + encodeURIComponent(MEM.type));
    if (MEM.q) qs.push('q=' + encodeURIComponent(MEM.q));
    Promise.all([api('GET', 'memory' + (qs.length ? '?' + qs.join('&') : '')), projectList(), api('GET', 'memory/queue')]).then(live(function (res) {
      var records = res[0].records, projects = res[1], queue = res[2];
      var scopeSel = h('select', { class: 'view-pick', 'aria-label': 'النطاق', onchange: function () { MEM.scope = scopeSel.value; MEM.type = ''; showMemory(which); } },
        h('option', { value: '' }, 'الشركة والمشاريع'), h('option', { value: 'company', selected: MEM.scope === 'company' ? true : null }, 'الشركة فقط'),
        projects.map(function (p) { return h('option', { value: String(p.id), selected: MEM.scope === String(p.id) ? true : null }, p.name); }));
      var types = MEM.scope === 'company' ? memMeta().company_types : MEM.scope ? memMeta().project_types : memMeta().company_types.concat(memMeta().project_types);
      var typeSel = h('select', { class: 'view-pick', 'aria-label': 'النوع', onchange: function () { MEM.type = typeSel.value; showMemory(which); } },
        h('option', { value: '' }, 'كل الأنواع'), types.map(function (t) { return h('option', { value: t.key, selected: MEM.type === t.key ? true : null }, t.label); }));
      var q = h('input', { type: 'search', name: 'q', value: MEM.q, placeholder: 'ابحث في العناوين والنصوص والوسوم', 'aria-label': 'بحث في الذاكرة', enterkeyhint: 'search', autocomplete: 'off' });
      render([
        pageHead('ذاكرة الشركة', 'المعرفة المعتمدة للشركة ومشاريعها: يكتبها الموظفون ويعتمدها المعتمدون، ولا يعتمد الذكاء الاصطناعي شيئًا.',
          h('button', { class: 'btn', type: 'button', onclick: function () { memForm(null, { projects: projects }); } }, icon('plus'), 'إضافة معرفة')),
        memTabs(which === 'retired' ? 'retired' : 'list', queue.pending.length),
        h('form', { class: 'search', role: 'search', onsubmit: function (e) { e.preventDefault(); MEM.q = q.value.trim(); showMemory(which); } }, icon('search'), q),
        h('div', { class: 'ag-filters' }, scopeSel, typeSel),
        records.length ? h('ul', { class: 'list' }, records.map(function (r) {
          return rowLink('#/memory/r/' + r.uid, icon('book', 'proj-ic'), r.title, memRowMeta(r), memTags(r));
        })) : h('p', { class: 'empty' }, MEM.q || MEM.type || MEM.scope ? 'لا سجلات تطابق هذا البحث.'
          : which === 'retired' ? 'لا سجلات سابقة (مستبدلة أو ملغاة).' : 'لا توجد معرفة معتمدة بعد. أضف أول سجل: سياسة أو قرار أو درس مستفاد.'),
      ]);
    }), live(failView));
  }

  function showMemoryQueue() {
    loadingView(3);
    var approver = memMeta().approver;
    Promise.all([api('GET', 'memory/queue'), approver ? api('GET', 'memory/status') : Promise.resolve(null)]).then(live(function (res) {
      var d = res[0], st = res[1];
      var row = function (v, mine) {
        var li = h('li', { class: 'mem-q' },
          h('a', { class: 'main', href: '#/memory/r/' + v.uid }, icon('book', 'proj-ic'),
            h('span', { class: 'txt' }, h('span', { class: 'name' }, v.title),
              h('span', { class: 'meta' }, [memTypeLabel(v.scope, v.type), v.scope === 'project' ? (v.project || 'مشروع') : 'الشركة',
                (v.current_version ? 'تعديل (نسخة ' + NUM.format(v.version) + ')' : 'سجل جديد'), person(v.author), date(v.created_at)].join(' · '))),
            mine ? h('span', { class: 'tag' }, VSTATUS[v.status]) : null, icon('chev')));
        return li;
      };
      var status = st ? h('section', { class: 'card mem-sync' },
        h('h2', null, 'النسخ إلى GitHub'),
        h('p', null, st.mirror ? 'المستودع: ' : 'لم يُضبط الربط مع GitHub بعد: السجلات المعتمدة تنتظر حتى يُضبط.', st.mirror ? h('bdi', { dir: 'ltr' }, st.mirror) : null),
        h('p', { class: 'meta' }, ['synced', 'queued', 'failed', 'blocked', 'drift'].filter(function (k) { return st.counts[k]; }).map(function (k) {
          return (k === 'synced' ? 'منسوخ' : SYNC_LABEL[k]) + ': ' + NUM.format(st.counts[k]);
        }).join(' · ') || 'لا سجلات منسوخة بعد.'),
        st.mirror ? h('button', { class: 'btn light small', type: 'button', onclick: function (e) {
          e.target.disabled = true;
          api('POST', 'memory/sync', {}).then(function (r) {
            toast(r.pushed ? 'نُسخ ' + NUM.format(r.pushed) + ' إلى GitHub.' : 'لا جديد للنسخ.');
            showMemoryQueue();
          }, function (err) { e.target.disabled = false; oops(err); });
        } }, 'مزامنة الآن') : null) : null;
      render([
        pageHead('ذاكرة الشركة'),
        memTabs('queue', d.pending.length),
        status,
        sectionTitle('بانتظار الاعتماد', d.pending.length),
        d.pending.length ? h('ul', { class: 'list' }, d.pending.map(function (v) { return row(v, false); }))
          : h('p', { class: 'empty-inline' }, 'لا شيء بانتظار الاعتماد.'),
        approver ? null : h('p', { class: 'field-hint' }, 'يعتمد السجلات المعتمدون الذين حددتهم الإدارة. تبقى النسخة المعتمدة السابقة سارية حتى يُعتمد التعديل.'),
        d.mine.length ? sectionTitle('مسوداتي والمرفوضة', d.mine.length) : null,
        d.mine.length ? h('ul', { class: 'list' }, d.mine.map(function (v) { return row(v, true); })) : null,
      ]);
    }), live(failView));
  }

  function showMemoryRecord(uid) {
    loadingView(3);
    Promise.all([api('GET', 'memory/' + uid), projectList()]).then(live(function (res) {
      drawMemoryRecord(res[0], res[1]);
    }), live(failView));
  }
  function drawMemoryRecord(d, projects) {
    var r = d.record, approver = memMeta().approver;
    var cur = d.versions.filter(function (v) { return v.version === r.current_version; })[0];
    var shown = cur || d.versions[0]; // newest first: an unapproved record shows its latest text
    var waiting = d.versions.filter(function (v) { return v.status === 'pending' || v.status === 'draft'; });
    var src = d.source || { kind: 'manual', kept: true };
    var srcText = src.kind === 'chat' ? (src.kept ? h('a', { href: '#/f/' + src.project_id + '/chat' }, 'من رسالة محفوظة في محادثة المشروع') : 'من رسالة في محادثة — المصدر لم يعد محفوظًا')
      : src.kind === 'file' ? (src.kept ? 'من الملف: ' + src.name : 'من ملف — المصدر لم يعد محفوظًا')
      : src.kind === 'event' ? (src.kept ? 'من موعد في الأجندة: ' + src.title : 'من موعد — المصدر لم يعد محفوظًا')
      : src.kind === 'ai' ? 'اقتراح من المساعد الذكي السابق، راجعه شخص' : 'كتابة مباشرة';
    var banner = r.status === 'superseded' ? h('p', { class: 'banner' }, 'هذا السجل مستبدَل ويبقى للتاريخ فقط. ', h('a', { href: '#/memory/r/' + r.superseded_by }, 'افتح السجل الجديد'))
      : r.status === 'obsolete' ? h('p', { class: 'banner' }, 'هذا السجل ملغى ولم يعد ساريًا. يبقى للتاريخ فقط.')
      : !cur ? h('p', { class: 'banner' }, 'هذا السجل لم يُعتمد بعد، فلا يُعتمد عليه في الإجابات.') : null;
    var actions = [];
    if (r.status === 'active') actions.push(h('button', { class: 'btn light', type: 'button', onclick: function () { memForm(r, { projects: projects, from: shown }); } }, icon('edit'), cur ? 'اقتراح تعديل' : 'تعديل'));
    if (approver && r.status === 'active' && cur && r.type !== 'profile') actions.push(h('button', { class: 'btn light', type: 'button', onclick: function () {
      confirmSheet('إلغاء السجل', r.storage === 'github' ? 'يصبح السجل ملغى ويبقى للتاريخ، ويُحدَّث ملفه في GitHub ليقول ذلك. لا يمكن حذف سجل نُسخ إلى GitHub.' : 'يصبح السجل ملغى ويبقى للتاريخ.', 'إلغاء السجل').then(function (ok) {
        if (ok) api('POST', 'memory/' + r.uid + '/obsolete', {}).then(function () { toast('أُلغي السجل.'); showMemoryRecord(r.uid); }, oops);
      });
    } }, 'إلغاء السجل'));
    var needsSync = approver && r.storage === 'github' && cur && (['failed', 'blocked', 'drift'].indexOf(r.sync_state) >= 0 || (r.sync_state === 'queued' && r.sync_attempts > 0));
    if (needsSync) actions.push(h('button', { class: 'btn light', type: 'button', onclick: function () { memResync(r); } },
      r.sync_state === 'drift' ? 'إعادة نسخة مساحة العمل إلى GitHub' : 'إعادة المزامنة'));
    var canDelete = (approver && r.storage === 'workspace' && !r.synced_at) || (!cur && !r.synced_at && (approver || r.original_author === ME.email));
    if (canDelete) actions.push(h('button', { class: 'btn light danger-text', type: 'button', onclick: function () {
      confirmSheet('حذف نهائي', 'يُحذف السجل وكل نسخه نهائيًا من مساحة العمل. لا يمكن التراجع.', 'حذف نهائي').then(function (ok) {
        if (ok) api('DELETE', 'memory/' + r.uid).then(function () { toast('حُذف السجل.'); go('#/memory'); }, oops);
      });
    } }, icon('trash'), 'حذف نهائي'));
    if (approver && ((r.storage === 'github' && !r.synced_at && ['none', 'blocked'].indexOf(r.sync_state) >= 0) || (r.storage === 'workspace' && r.status === 'active'))) {
      actions.push(h('button', { class: 'btn light', type: 'button', onclick: function () { memStorage(r); } }, r.storage === 'github' ? 'إبقاؤه في مساحة العمل فقط' : 'نسخه إلى GitHub'));
    }
    render([
      h('p', { class: 'crumbs' }, h('a', { href: '#/memory' }, 'ذاكرة الشركة')),
      pageHead(shown.title, [memTypeLabel(r.scope, shown.type), r.scope === 'project' ? (r.project || 'مشروع') : 'الشركة', certLabel(shown.certainty)].join(' · ')),
      banner,
      approver && r.sync_state === 'drift' ? h('p', { class: 'banner' }, 'عُدّل ملف هذا السجل في GitHub مباشرة (أو حُذف). لا يُستورد التعديل: راجعه في GitHub يدويًا، أو أعد نسخة مساحة العمل.') : null,
      approver && r.sync_state === 'blocked' ? h('p', { class: 'banner' }, 'النسخ محجوب: وُجد في النص ما يشبه معلومات حساسة. عدّل السجل، أو أكّد النسخ.') : null,
      approver && r.sync_state === 'failed' ? h('p', { class: 'banner' }, 'تعذر النسخ إلى GitHub بعد عدة محاولات (' + (r.sync_error || '') + ').') : null,
      h('article', { class: 'card mem-body' },
        h('div', { class: 'mem-text', dir: 'auto' }, shown.body),
        shown.tags ? h('p', { class: 'mem-tags' }, shown.tags.split(',').map(function (t) { return h('span', { class: 'tag' }, t.trim()); })) : null),
      h('dl', { class: 'mem-facts' },
        h('dt', null, 'المصدر'), h('dd', null, srcText),
        h('dt', null, 'كتبه أولًا'), h('dd', null, h('bdi', null, person(r.original_author)), ' · ', date(r.created_at)),
        cur ? h('dt', null, 'اعتمده') : null, cur ? h('dd', null, h('bdi', null, person(cur.decided_by)), ' · ', date(cur.decided_at)) : null,
        h('dt', null, 'الحفظ'), h('dd', null, r.storage === 'github' ? 'يُنسخ إلى مستودع GitHub الخاص بعد الاعتماد' : 'في مساحة العمل فقط (يمكن حذفه نهائيًا)'),
        r.supersedes ? h('dt', null, 'يحل محل') : null, r.supersedes ? h('dd', null, h('a', { href: '#/memory/r/' + r.supersedes }, 'السجل السابق')) : null,
        approver && r.path && memMeta().mirror ? h('dt', null, 'في GitHub') : null,
        approver && r.path && memMeta().mirror ? h('dd', null, r.synced_at ? h('a', { href: 'https://github.com/' + memMeta().mirror + '/blob/main/' + r.path, target: '_blank', rel: 'noopener', dir: 'ltr' }, r.path) : h('bdi', { dir: 'ltr' }, r.path), r.synced_at ? '' : ' (لم يُنسخ بعد)') : null),
      actions.length ? h('div', { class: 'mem-actions' }, actions) : null,
      waiting.length ? sectionTitle('بانتظار الاعتماد', waiting.length) : null,
      waiting.length ? h('div', null, waiting.map(function (v) { return memWaitingCard(r, v, cur); })) : null,
      sectionTitle('سجل النسخ', d.versions.length),
      h('ul', { class: 'list mem-versions' }, d.versions.map(function (v) {
        return h('li', null, h('div', { class: 'main' }, h('span', { class: 'txt' },
          h('span', { class: 'name' }, 'نسخة ' + NUM.format(v.version) + ': ' + v.title),
          h('span', { class: 'meta' }, [VSTATUS[v.status] + (v.version === r.current_version ? ' (السارية)' : ''), person(v.author), date(v.created_at), v.decision_note || ''].filter(Boolean).join(' · ')))));
      })),
    ]);
  }
  function memWaitingCard(r, v, cur) {
    var approver = memMeta().approver, mine = v.author === ME.email;
    var btns = [];
    if (approver && (v.status === 'pending' || mine)) {
      btns.push(h('button', { class: 'btn small', type: 'button', onclick: function () { memApprove(r, v); } }, 'اعتماد'));
      btns.push(h('button', { class: 'btn light small', type: 'button', onclick: function () {
        var note = h('textarea', { name: 'note', maxlength: '300', rows: '3' });
        sheet({ title: 'رفض النسخة', body: [h('label', null, 'سبب الرفض (اختياري، يراه الكاتب)', note)],
          actions: [{ label: 'رفض', cls: 'danger', value: 'ok' }, { label: 'تراجع', cls: 'light', value: 'cancel' }] }).then(function (x) {
          if (x !== 'ok') return;
          api('POST', 'memory/' + r.uid + '/versions/' + v.version + '/reject', { note: note.value.trim() }).then(function () { toast('رُفضت النسخة.'); showMemoryRecord(r.uid); }, oops);
        });
      } }, 'رفض'));
    }
    if (v.status === 'draft' && mine) btns.push(h('button', { class: 'btn light small', type: 'button', onclick: function () {
      api('POST', 'memory/' + r.uid + '/versions/' + v.version + '/submit', {}).then(function () { toast('أُرسلت للاعتماد.'); showMemoryRecord(r.uid); }, oops);
    } }, 'إرسال للاعتماد'));
    return h('section', { class: 'card mem-wait' },
      h('p', { class: 'meta' }, 'نسخة ' + NUM.format(v.version) + ' · ' + VSTATUS[v.status] + ' · ', h('bdi', null, person(v.author)), ' · ' + date(v.created_at)),
      h('h3', null, v.title),
      cur && cur.title !== v.title ? h('p', { class: 'field-hint' }, 'العنوان المعتمد حاليًا: ' + cur.title) : null,
      h('div', { class: 'mem-text', dir: 'auto' }, v.body),
      h('p', { class: 'meta' }, certLabel(v.certainty) + (v.tags ? ' · ' + v.tags : '')),
      btns.length ? h('div', { class: 'mem-actions' }, btns) : null);
  }

  /** Approval, with the GitHub warning and the content scan's confirmation when it finds something. */
  function memApprove(r, v, confirmScan) {
    var go2 = function () {
      api('POST', 'memory/' + r.uid + '/versions/' + v.version + '/approve', confirmScan ? { confirm_scan: true } : {}).then(function (res) {
        toast(res.sync === 'queued' ? 'اعتُمد، ويُنسخ إلى GitHub خلال لحظات.' : 'اعتُمد.');
        showMemoryRecord(r.uid);
      }, function (err) {
        if (err.code === 'scan') return memScanSheet(err.data.found).then(function (ok) { if (ok) memApprove(r, v, true); });
        oops(err);
      });
    };
    if (r.storage !== 'github' || confirmScan) return go2();
    sheet({ title: 'اعتماد النسخة', body: [h('p', null, 'تصبح هذه النسخة هي السارية في الإجابات.'), h('p', { class: 'sheet-note' }, GITHUB_WARN)],
      actions: [{ label: 'اعتماد ونسخ إلى GitHub', value: 'ok' }, { label: 'تراجع', cls: 'light', value: 'cancel' }] })
      .then(function (x) { if (x === 'ok') go2(); });
  }
  function memScanSheet(found) {
    return sheet({ title: 'معلومات قد تكون حساسة', body: [
      h('p', null, 'وُجد في النص: ' + found.map(function (f) { return f.label; }).join('، ') + '.'),
      h('p', { class: 'sheet-note' }, 'لا تُنسخ إلى GitHub أرقام الهواتف ولا عناوين البريد ولا كلمات السر إلا إذا أكدت أن ذلك مقصود. الأفضل تعديل السجل لإزالتها، أو حفظه «في مساحة العمل فقط».'),
    ], actions: [{ label: 'أؤكد: انسخه كما هو', cls: 'danger', value: 'ok' }, { label: 'تراجع', cls: 'light', value: 'cancel' }] })
      .then(function (x) { return x === 'ok'; });
  }
  function memResync(r) {
    api('POST', 'memory/' + r.uid + '/resync', {}).then(function () { toast('سيُعاد النسخ خلال لحظات.'); showMemoryRecord(r.uid); }, function (err) {
      if (err.code === 'scan') return memScanSheet(err.data.found).then(function (ok) {
        if (ok) api('POST', 'memory/' + r.uid + '/resync', { confirm_scan: true }).then(function () { toast('سيُعاد النسخ خلال لحظات.'); showMemoryRecord(r.uid); }, oops);
      });
      oops(err);
    });
  }
  function memStorage(r) {
    var to = r.storage === 'github' ? 'workspace' : 'github';
    var text = to === 'github' ? GITHUB_WARN : 'يبقى السجل في مساحة العمل فقط، ولا يُنسخ إلى GitHub. يمكن حذفه نهائيًا لاحقًا.';
    sheet({ title: to === 'github' ? 'نسخه إلى GitHub' : 'إبقاؤه في مساحة العمل فقط', body: [h('p', null, text)],
      actions: [{ label: 'تأكيد', value: 'ok' }, { label: 'تراجع', cls: 'light', value: 'cancel' }] }).then(function (x) {
      if (x === 'ok') api('PATCH', 'memory/' + r.uid, { storage: to }).then(function () { toast('حُفظ.'); showMemoryRecord(r.uid); }, oops);
    });
  }

  /**
   * New record (rec null) or a new version of rec. opts: { projects, from (version to start from),
   * preset: { scope, project_id, body, source_ref }, draft (the typed form, after an error) }.
   */
  function memForm(rec, opts) {
    opts = opts || {};
    var meta = memMeta(), approver = meta.approver;
    var p = opts.preset || {};
    var v = opts.draft || (rec ? { scope: rec.scope, project_id: rec.project_id ? String(rec.project_id) : '', type: opts.from.type, title: opts.from.title, body: opts.from.body,
        tags: opts.from.tags || '', certainty: opts.from.certainty, storage: rec.storage, direct: approver }
      : { scope: p.scope || (MEM.scope && MEM.scope !== 'company' ? 'project' : 'company'), project_id: p.project_id ? String(p.project_id) : (MEM.scope && MEM.scope !== 'company' ? MEM.scope : ''),
        type: p.type || '', title: p.title || '', body: p.body || '', tags: '', certainty: p.certainty || 'confirmed', storage: 'github', direct: approver });
    var scope = h('select', { name: 'scope', disabled: rec ? true : null }, h('option', { value: 'company', selected: v.scope === 'company' ? true : null }, 'معرفة عامة للشركة'),
      h('option', { value: 'project', selected: v.scope === 'project' ? true : null }, 'خاصة بمشروع'));
    var proj = h('select', { name: 'project', disabled: rec ? true : null }, (opts.projects || []).map(function (x) { return h('option', { value: String(x.id), selected: v.project_id === String(x.id) ? true : null }, x.name); }));
    var projBox = h('label', null, 'المشروع', proj);
    var type = h('select', { name: 'type' });
    var title = h('input', { type: 'text', name: 'title', maxlength: '150', required: true, autocomplete: 'off', value: v.title });
    var body = h('textarea', { name: 'body', maxlength: '8000', rows: '7', required: true });
    body.value = v.body;
    var tags = h('input', { type: 'text', name: 'tags', maxlength: '200', autocomplete: 'off', value: v.tags, placeholder: 'مثال: تبريد، صيانة' });
    var cert = h('select', { name: 'certainty' }, meta.certainty.map(function (c) { return h('option', { value: c.key, selected: v.certainty === c.key ? true : null }, c.label); }));
    var gh = h('input', { type: 'radio', name: 'storage', value: 'github', checked: v.storage !== 'workspace' ? true : null, disabled: rec ? true : null });
    var ws = h('input', { type: 'radio', name: 'storage', value: 'workspace', checked: v.storage === 'workspace' ? true : null, disabled: rec ? true : null });
    var direct = approver ? h('input', { type: 'checkbox', name: 'direct', checked: v.direct ? true : null }) : null;
    function fill() {
      var list = scope.value === 'project' ? meta.project_types : meta.company_types;
      var keep = type.value || v.type;
      clear(type);
      add(type, list.filter(function (t) { return t.key !== 'profile' || !rec || rec.type === 'profile'; }).map(function (t) { return h('option', { value: t.key }, t.label); }));
      if (list.some(function (t) { return t.key === keep; })) type.value = keep;
      else if (type.value === 'profile' && type.options.length > 1) type.selectedIndex = 1; // never start on the company profile by accident
      projBox.hidden = scope.value !== 'project';
    }
    scope.addEventListener('change', fill);
    fill();
    if (rec && rec.type === 'profile') type.disabled = true;
    function read() {
      return { scope: scope.value, project_id: proj.value, type: type.value, title: title.value.trim(), body: body.value.trim(), tags: tags.value.trim(), certainty: cert.value,
        storage: ws.checked ? 'workspace' : 'github', direct: !!(direct && direct.checked) };
    }
    if (!(opts.projects || []).length && !rec) scope.querySelector('option[value=project]').disabled = true;
    sheet({ title: rec ? (rec.current_version ? 'اقتراح تعديل' : 'تعديل السجل') : 'إضافة معرفة', body: [
      h('label', null, 'النطاق', scope), projBox,
      h('label', null, 'النوع', type),
      h('label', null, 'العنوان', title),
      h('label', null, 'النص', body),
      h('p', { class: 'field-hint' }, 'اكتب المعلومة كما ينبغي أن تُفهم بعد سنوات: من، ماذا، متى، ولماذا. لا تلصق محادثات كاملة.'),
      h('label', null, 'وسوم (اختياري، تفصلها فواصل)', tags),
      h('label', null, 'درجة اليقين', cert), h('p', { class: 'field-hint' }, CERT_HINT),
      h('fieldset', { class: 'mem-storage' }, h('legend', null, 'الحفظ'),
        h('label', { class: 'check-row' }, gh, h('span', null, 'يُنسخ إلى مستودع GitHub الخاص بعد الاعتماد (الافتراضي)')),
        h('label', { class: 'check-row' }, ws, h('span', null, 'في مساحة العمل فقط: لمعلومات شخصية أو ما قد يلزم حذفه نهائيًا'))),
      rec ? null : h('p', { class: 'sheet-note' }, GITHUB_WARN),
      direct ? h('label', { class: 'check-row' }, direct, h('span', null, 'اعتماد مباشر (أنت من المعتمدين)')) : h('p', { class: 'field-hint' }, 'يُرسل للاعتماد. يعتمده أحد المعتمدين قبل أن يُعتمد عليه.'),
    ], actions: [{ label: rec ? 'حفظ النسخة' : 'حفظ', value: 'ok', submit: true }, { label: 'إلغاء', cls: 'light', value: 'cancel' }] })
      .then(function (res) {
        if (res !== 'ok') return;
        var x = read();
        if (!x.title || !x.body) { toast(ERR.mem_fields, true); return memForm(rec, assign(opts, { draft: x })); }
        if (rec) return memSave(rec, x, opts, null);
        // similar records first, so the author can choose «new», «new version of …» or «supersede …»
        api('GET', 'memory/similar?q=' + encodeURIComponent(x.title + ' ' + x.body.slice(0, 200))).then(function (s) {
          if (!s.records.length) return memSave(null, x, opts, null);
          memChoose(s.records, x, opts);
        }, function () { memSave(null, x, opts, null); });
      });
  }
  function assign(a, b) { var o = {}; Object.keys(a).forEach(function (k) { o[k] = a[k]; }); Object.keys(b).forEach(function (k) { o[k] = b[k]; }); return o; }
  function memChoose(list, x, opts) {
    var choice = 'new';
    var radios = [h('label', { class: 'check-row' }, h('input', { type: 'radio', name: 'pick', value: 'new', checked: true }), h('span', null, 'سجل جديد مستقل'))];
    list.forEach(function (r) {
      // a new version keeps the record's storage: offer it only where that matches the author's choice
      if (r.storage === x.storage) radios.push(h('label', { class: 'check-row' }, h('input', { type: 'radio', name: 'pick', value: 'v:' + r.uid + ':' + r.storage }), h('span', null, 'نسخة جديدة من: ', h('b', null, r.title))));
      if (r.type !== 'profile') radios.push(h('label', { class: 'check-row' }, h('input', { type: 'radio', name: 'pick', value: 's:' + r.uid }), h('span', null, 'يحل محل: ', h('b', null, r.title), ' (يصبح القديم مستبدَلًا عند الاعتماد)')));
    });
    sheet({ title: 'سجلات مشابهة', body: [h('p', null, 'وُجدت سجلات معتمدة تشبه ما كتبت. ماذا تريد؟'), h('fieldset', { class: 'mem-pick' }, radios)],
      actions: [{ label: 'متابعة', value: 'ok' }, { label: 'رجوع إلى النص', cls: 'light', value: 'back' }] }).then(function (res) {
      if (res === 'back') return memForm(null, assign(opts, { draft: x }));
      if (res !== 'ok') return;
      var sel = dlg.querySelector('input[name=pick]:checked');
      choice = sel ? sel.value : 'new';
      if (choice.indexOf('v:') === 0) { var parts = choice.split(':'); return memSave({ uid: parts[1], storage: parts[2] }, x, opts, null); }
      memSave(null, x, opts, choice.indexOf('s:') === 0 ? choice.slice(2) : null);
    });
  }
  function memSave(rec, x, opts, supersedes, confirmScan) {
    var p = opts.preset || {};
    var b = { title: x.title, body: x.body, tags: x.tags, certainty: x.certainty, approve: x.direct || undefined, confirm_scan: confirmScan || undefined };
    if (!rec || rec.scope) b.type = x.type; // a new version of a record picked from «similar» keeps its own type
    if (!rec) {
      b.scope = x.scope; b.storage = x.storage;
      if (x.scope === 'project') b.project_id = +x.project_id;
      if (supersedes) b.supersedes = supersedes;
      if (p.source_ref) b.source_ref = p.source_ref;
    }
    var ask2 = x.direct && (rec ? rec.storage : x.storage) !== 'workspace' && !confirmScan && !opts.warned
      ? sheet({ title: 'اعتماد مباشر', body: [h('p', { class: 'sheet-note' }, GITHUB_WARN)], actions: [{ label: 'اعتماد ونسخ إلى GitHub', value: 'ok' }, { label: 'تراجع', cls: 'light', value: 'cancel' }] })
      : Promise.resolve('ok');
    ask2.then(function (go3) {
      if (go3 !== 'ok') return memForm(rec && rec.current_version !== undefined ? rec : null, assign(opts, { draft: x }));
      api('POST', rec ? 'memory/' + rec.uid + '/versions' : 'memory', b).then(function (res) {
        toast(res.status === 'approved' ? (res.sync === 'queued' ? 'اعتُمد، ويُنسخ إلى GitHub خلال لحظات.' : 'اعتُمد وحُفظ.') : 'أُرسل للاعتماد.');
        go('#/memory/r/' + res.uid);
      }, function (err) {
        if (err.code === 'scan') return memScanSheet(err.data.found).then(function (ok) {
          if (ok) memSave(rec, x, assign(opts, { warned: true }), supersedes, true);
          else memForm(rec && rec.current_version !== undefined ? rec : null, assign(opts, { draft: x }));
        });
        if (err.code === 'profile_exists' && err.data.uid) { toast(ERR.profile_exists, true); return go('#/memory/r/' + err.data.uid); }
        toast(errText(err), true);
        memForm(rec && rec.current_version !== undefined ? rec : null, assign(opts, { draft: x }));
      });
    });
  }
  /** «حفظ في ذاكرة الشركة» from a saved chat message: a proposal with the message as its source. */
  function memFromMessage(c, m) {
    projectList().then(function (projects) {
      memForm(null, { projects: projects, preset: { scope: 'project', project_id: c.pid, body: m.text || m.transcript || '', source_ref: 'chat:' + m.id + '@' + m.created_at } });
    }, oops);
  }
  function homeMemory(m) {
    if (!m || !m.approver || !(m.pending || m.attention)) return null;
    return h('a', { class: 'card mem-home', href: '#/memory/queue' }, icon('book', 'proj-ic'),
      h('span', null, m.pending ? 'في ذاكرة الشركة ' + (m.pending === 1 ? 'نسخة واحدة بانتظار اعتمادك' : NUM.format(m.pending) + ' نسخ بانتظار اعتمادك') : '',
        m.attention ? (m.pending ? ' · ' : '') + NUM.format(m.attention) + ' تحتاج مراجعة في النسخ إلى GitHub' : ''), icon('chev'));
  }

  // ---------------------------------------------------------------- the company brain (hq-brain.js)
  var HQ = window.ABHQ({ h: h, add: add, clear: clear, icon: icon, api: api, API: API, ERR: ERR, errText: errText, toast: toast, sheet: sheet, dlg: dlg,
    render: render, live: live, go: go, pageHead: pageHead, sectionTitle: sectionTitle, skeleton: skeleton, busyBtn: busyBtn, aiText: aiText, NUM: NUM,
    setUnread: function () { setUnread(unreadNow); }, ago: ago, date: date, clock: clock, fileIcon: fileIcon, size: size, newCid: newCid, nearBottom: nearBottom, toBottom: toBottom,
    voiceType: voiceType, recordBar: recordBar, startRecording: startRecording,
    chatMode: function (on) { app.classList.toggle('chat-mode', on); document.body.classList.toggle('in-chat', on); } });

  // ---------------------------------------------------------------- start
  api('GET', 'me').then(function (d) {
    ME = d;
    (d.categories || []).forEach(function (c) { CAT[c.key] = c.label; if (c.dir) CAT_DIR[c.key] = c.dir; CATS.push(c); });
    (d.event_categories || []).forEach(function (c) { ECAT[c.key] = c.label; ECATS.push(c); });
    document.getElementById('who').textContent = person(d.email);
    document.getElementById('whoFull').textContent = d.email;
    document.getElementById('trashLink').hidden = !d.admin;
    document.getElementById('exportLink').hidden = !d.admin;
    document.getElementById('pushLink').addEventListener('click', function () { document.querySelectorAll('details.menu').forEach(function (m) { m.open = false; }); pushSheet(); });
    bootDone();
    HQ.start(function () { if (/^#?\/?$/.test(location.hash)) route(); });
    window.addEventListener('hashchange', route);
    route();
    // Home, Tasks and Conversations load the overview themselves; elsewhere fetch it once for the badge
    if (!/^(|tasks|chats)$/.test(location.hash.replace(/^#\/?/, ''))) overview().catch(function () { /* badge stays hidden */ });
  }, function (e) { bootDone(); failView(e); });
})();
