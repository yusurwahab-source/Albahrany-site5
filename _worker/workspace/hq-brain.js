/* The company brain (ALBAHRANY AI HQ) inside the workspace: one conversation, one page for its work, one for its
   digital employees and one small settings panel. Loaded before ws.js, which passes its helpers in (ABHQ(kit)); the server
   side is _worker/src/api/workspace-hq.js. Everything received is put on the page as text, never as HTML.
   Screens: #/brain (the last conversation), #/brain/c/<id>, #/brain/work, #/brain/team, #/brain/settings,
   #/brain/r/<job id> (one piece of research).
   People the brain does not know, and sites where it is not connected, see none of this. */
window.ABHQ = function (kit) {
  'use strict';
  var h = kit.h, add = kit.add, clear = kit.clear, icon = kit.icon, api = kit.api, ERR = kit.ERR, NUM = kit.NUM;
  var NAME = 'عقل البحراني';
  var MAX_FILE = 25 * 1048576, MAX_FILES = 10, LAST = 'ab-hq-conv', DRAFT = 'ab-hq-draft', ORCHESTRATOR = 'executive_orchestrator', NONE = 'ab-hq-none';
  var EXAMPLES = ['شنو المهام اللي تشتغل عليها حاليًا؟', 'سجّل مشروعًا جديدًا فقط، بلا أي عمل عليه', 'راجع الملف المرفق وأعطني ملخصًا'];
  var CHANNEL = { telegram_private: 'تيليجرام', telegram_group: 'مجموعة تيليجرام', email: 'البريد' };

  Object.assign(ERR, {
    hq_off: 'عقل البحراني غير موصول بمساحة العمل بعد.',
    hq_no_access: 'حسابك غير مضاف إلى عقل البحراني. اطلب إضافته من المدير.',
    hq_unavailable: 'تعذر الوصول إلى عقل البحراني الآن. حاول بعد قليل.',
    hq_file_size: 'الملف أكبر من 25 ميغابايت. ارفعه إلى ملفات المشروع بدل إرفاقه هنا.',
    forbidden: 'لا تملك صلاحية هذا الإجراء.',
    already_decided: 'اتُّخذ القرار في هذا الطلب من قبل. حُدّثت القائمة.',
    bad_request: 'القيمة غير صالحة.',
    stt_off: 'تحويل الصوت إلى نص غير متاح الآن. اكتب رسالتك.',
    stt_limit: 'بلغ تحويل الصوت إلى نص حد اليوم أو حد الميزانية. اكتب رسالتك.',
    stt_failed: 'تعذر تحويل التسجيل إلى نص. أعد التسجيل أو اكتب رسالتك.',
    stt_empty: 'لم يُسمع كلام واضح في التسجيل. أعد التسجيل قرب الميكروفون.',
  });

  // null = not known yet; otherwise what hq/me answered
  var me = null;
  var asking = null;
  // the open conversation outlives its screen: an answer that arrives while the person is on another
  // page is kept and shown when they come back
  var conv = fresh(stored(LAST));
  var ui = null; // the conversation screen on the page now, or null

  function stored(k) { try { return localStorage.getItem(k) || ''; } catch (e) { return ''; } }
  function store(k, v) { try { if (v) localStorage.setItem(k, v); else localStorage.removeItem(k); } catch (e) { /* private mode */ } }
  function fresh(id) { return { id: id || null, items: [], files: [], loaded: !id, waiting: null }; }

  // ---------------------------------------------------------------- who may see it
  function on() { return !!(me && me.available); }
  function check() {
    if (me) return Promise.resolve(me);
    if (!asking) {
      asking = api('GET', 'hq/me').then(function (d) { me = d; asking = null; showNav(); return d; }, function (e) { asking = null; throw e; });
    }
    return asking;
  }
  function showNav() {
    document.getElementById('navBrain').hidden = !on();
    // on phones the bar has four places: the brain takes the one of «المحادثات», which moves to «المزيد»
    if (on()) { document.getElementById('navChats').removeAttribute('data-primary'); kit.setUnread(); }
  }
  /** Asked once per page load; a "no" is remembered for this browser tab, so ordinary staff cost nothing. */
  function start(redrawHome) {
    try { if (sessionStorage.getItem(NONE)) { me = { available: false }; return; } } catch (e) { /* private mode */ }
    check().then(function (d) {
      if (d.available) redrawHome();
      else try { sessionStorage.setItem(NONE, '1'); } catch (e) { /* private mode */ }
    }, function () { /* not reachable now: the section stays hidden, the rest of the workspace is unaffected */ });
  }

  /** On Home: the way in, and how many things wait for this person. */
  function homeCard() {
    if (!on()) return null;
    var meta = h('span', { class: 'meta' }, 'اكتب ما تحتاجه، وهو يتولى الباقي');
    var card = h('a', { class: 'ai-entry', href: '#/brain' }, h('span', { class: 'hq-orb', 'aria-hidden': 'true' }, icon('brain')), h('span', { class: 'txt' }, h('span', { class: 'name' }, NAME), meta), h('span', { class: 'ai-go', 'aria-hidden': 'true' }, icon('chev')));
    var box = h('div', null, card);
    api('GET', 'hq/summary').then(function (d) {
      if (d.approvals.length) add(box, h('a', { class: 'card mem-home', href: '#/brain/work' }, icon('list'), h('span', null, waitingText(d.approvals.length)), icon('chev')));
    }, function () { /* the card alone is enough */ });
    return box;
  }
  /** On Home: the team by name and job, those at work first. A tap opens the employee's card. */
  function homeTeam() {
    if (!on()) return null;
    var box = h('section', { class: 'home-team' });
    api('GET', 'hq/roles').then(function (d) {
      if (!d.roles.length) return;
      var rank = function (r) { return !r.enabled ? 2 : r.working ? 0 : 1; };
      var list = d.roles.slice().sort(function (a, b) { return rank(a) - rank(b) || String(b.last_at || '').localeCompare(String(a.last_at || '')); });
      add(box, [kit.sectionTitle('فريق العقل', d.roles.length, { href: '#/brain/team', label: 'المكتب والفريق' }),
        h('ul', { class: 'hq-strip', tabindex: '0', 'aria-label': 'موظفو العقل' }, list.map(function (r) { return tile(r, d.can_edit); }))]);
    }, function () { /* Home is complete without it */ });
    return box;
  }
  function waitingText(n) {
    return n === 1 ? 'طلب واحد بانتظار موافقتك' : n === 2 ? 'طلبان بانتظار موافقتك' : NUM.format(n) + (n % 100 >= 3 && n % 100 <= 10 ? ' طلبات بانتظار موافقتك' : ' طلبًا بانتظار موافقتك');
  }

  // ---------------------------------------------------------------- screens
  function show(sub) {
    ui = null;
    if (!me) kit.render(kit.skeleton(3));
    check().then(kit.live(function () {
      if (!on()) return kit.render([kit.pageHead(NAME), h('p', { class: 'banner' }, ERR.hq_no_access)]);
      if (sub === 'work') return showWork();
      if (sub === 'team') return showTeam();
      if (sub.slice(0, 2) === 'r/') return showResearch(sub.slice(2));
      if (sub === 'settings') return showSettings();
      if (sub === 'system') return showSystem();
      var id = sub.slice(0, 2) === 'c/' ? sub.slice(2) : null;
      if (id && id !== conv.id) conv = fresh(id);
      showChat();
    }), kit.live(function (e) { failed(null, e); }));
  }
  function failed(tab, e) {
    kit.render([tab ? top(tab) : kit.pageHead(NAME), h('p', { class: 'banner', role: 'alert' }, kit.errText(e)),
      h('button', { class: 'btn', type: 'button', onclick: function () { show(tab && tab !== 'chat' ? tab : ''); } }, 'إعادة المحاولة')]);
  }
  function top(tab, buttons) {
    function link(key, href, label) { return h('a', { href: href, 'aria-current': tab === key ? 'page' : null }, label); }
    return [h('div', { class: 'head' }, h('a', { class: 'icon-btn back', href: '#/', 'aria-label': 'رجوع إلى الرئيسية' }, icon('back')), h('h1', null, NAME), buttons || null),
      h('nav', { class: 'tabs', 'aria-label': 'أقسام ' + NAME }, link('chat', '#/brain', 'المحادثة'), link('work', '#/brain/work', 'الأعمال'), link('team', '#/brain/team', 'الفريق'), link('settings', '#/brain/settings', 'الإعدادات'))];
  }

  // ---------------------------------------------------------------- conversation
  function showChat() {
    var u = ui = { onVoice: dictated, last: 0 };
    u.list = h('div', { class: 'msgs', role: 'log', 'aria-label': 'المحادثة مع ' + NAME });
    u.tray = h('ul', { class: 'hq-tray', 'aria-label': 'المرفقات' });
    u.note = h('p', { class: 'chat-status', role: 'status', hidden: true });
    var ta = u.input = h('textarea', { rows: '1', maxlength: '8000', placeholder: 'اكتب ما تحتاجه…', 'aria-label': 'رسالتك', dir: 'auto' });
    ta.value = stored(DRAFT);
    ta.addEventListener('input', function () { store(DRAFT, ta.value); u.syncButtons(); });
    var desktop = window.matchMedia && matchMedia('(hover: hover) and (pointer: fine)').matches;
    ta.addEventListener('keydown', function (e) {
      if (desktop && e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); submit(); }
    });
    ta.addEventListener('paste', function (e) {
      var files = e.clipboardData ? Array.prototype.slice.call(e.clipboardData.files || []) : [];
      if (files.length) { e.preventDefault(); attach(files); }
    });
    var picker = h('input', { type: 'file', multiple: true, hidden: true, 'aria-label': 'اختيار ملفات', onchange: function () { attach(Array.prototype.slice.call(picker.files || [])); picker.value = ''; } });
    var clip = h('button', { class: 'btn light round', type: 'button', 'aria-label': 'إرفاق ملف أو صورة', onclick: function () { picker.click(); } }, icon('clip'));
    var send = h('button', { class: 'btn send', type: 'submit', 'aria-label': 'إرسال' }, icon('send'));
    var mic = h('button', { class: 'btn round mic', type: 'button', 'aria-label': 'تسجيل رسالة صوتية', onclick: function () { kit.startRecording(u); } }, icon('mic'));
    var canVoice = !!me.dictation && !!kit.voiceType();
    u.composerParts = [clip, ta, send, mic];
    u.recBar = kit.recordBar(u);
    u.syncButtons = function () {
      var typed = !!ta.value.trim() || conv.files.length > 0;
      clip.hidden = ta.hidden = false;
      send.hidden = canVoice && !typed;
      mic.hidden = !canVoice || typed;
      send.disabled = mic.disabled = !!conv.waiting || !!u.dictating || conv.files.some(function (f) { return f.state === 'up'; });
      ta.style.height = 'auto';
      if (ta.scrollHeight) ta.style.height = Math.min(ta.scrollHeight + 2, 150) + 'px';
    };
    var form = h('form', { class: 'composer', onsubmit: function (e) { e.preventDefault(); submit(); } }, u.recBar, clip, picker, ta, send, mic);
    var screen = h('div', { class: 'chat' }, u.list, u.note, h('div', { class: 'hq-dock' }, u.who = h('div', { class: 'hq-who', hidden: true }), u.tray, form));
    // on a computer, files can be dropped anywhere on the conversation
    screen.addEventListener('dragover', function (e) { e.preventDefault(); });
    screen.addEventListener('drop', function (e) { e.preventDefault(); attach(Array.prototype.slice.call((e.dataTransfer && e.dataTransfer.files) || [])); });

    kit.render([top('chat', [
      h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'المحادثات السابقة', onclick: history }, icon('clock')),
      h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'محادثة جديدة', onclick: function () { if (!conv.waiting) open(null); } }, icon('plus'))]), screen]);
    kit.chatMode(true);
    drawTray();
    draw();
    kit.toBottom();
    if (!conv.loaded && !conv.waiting) load(conv);
  }
  /** Is the conversation screen of c on the page now? */
  function visible(c) { return ui && conv === c && ui.list.isConnected; }

  function open(id) {
    conv = fresh(id);
    store(LAST, id);
    if (/^#\/brain$/.test(location.hash)) show(''); else kit.go('#/brain');
  }

  function load(c) {
    return api('GET', 'hq/conversations/' + encodeURIComponent(c.id) + '/messages').then(function (d) {
      c.items = d.results; c.loaded = true;
      if (visible(c)) { draw(); kit.toBottom(); }
    }, function (e) {
      if (e.code === 'not_found' || e.code === 'forbidden') { // a conversation that is gone or not theirs: begin a new one
        store(LAST, '');
        if (conv === c) { conv = fresh(null); if (ui && ui.list.isConnected) draw(); }
        return;
      }
      if (visible(c)) add(clear(ui.list), [h('p', { class: 'banner' }, kit.errText(e)), h('button', { class: 'btn light', type: 'button', onclick: function () { add(clear(ui.list), h('p', { class: 'loading' }, 'جارٍ التحميل…')); load(c); } }, 'إعادة المحاولة')]);
    });
  }

  function draw() {
    if (!ui) return;
    var c = conv;
    clear(ui.list);
    drawWho();
    if (!c.loaded && !c.waiting) add(ui.list, h('p', { class: 'loading' }, 'جارٍ التحميل…'));
    else if (!c.items.length) add(ui.list, welcome());
    c.items.forEach(function (m, i) { add(ui.list, bubble(m, i === c.items.length - 1)); });
    if (c.waiting) add(ui.list, h('div', { class: 'msg hq-msg' }, h('div', { class: 'bubble' }, h('p', { class: 'hq-think', role: 'status' }, h('span', { class: 'hq-dots', 'aria-hidden': 'true' }), c.waiting.slow ? 'ما زال يعمل على طلبك. يمكنك مغادرة الصفحة والعودة لاحقًا.' : 'يعمل على طلبك…'))));
    ui.syncButtons();
  }
  /** Says who the next message goes to, while the person talks to one employee. */
  function drawWho() {
    ui.who.hidden = !conv.role;
    add(clear(ui.who), conv.role ? [h('span', { class: 'hq-who-id' }, conv.role.face ? h('span', { class: 'hq-face', 'data-dept': conv.role.face.department }, ABArt.avatar(conv.role.face)) : null, h('span', null, 'تتحدث مع: ', h('b', null, conv.role.title))),
      h('button', { class: 'link', type: 'button', onclick: function () { conv.role = null; draw(); ui.input.focus(); } }, 'العودة إلى العقل')] : null);
  }
  /** A new conversation with one employee, from their card. */
  function talkTo(r, text) {
    kit.dlg.close('link');
    conv = fresh(null);
    store(LAST, '');
    if (r.name !== ORCHESTRATOR) conv.role = { name: r.name, title: r.title, ask: r.ask, face: { name: r.name, department: r.department } };
    if (text) { var typed = stored(DRAFT).trim(); store(DRAFT, typed ? typed + '\n' + text : text); }
    kit.go('#/brain');
  }
  function welcome() {
    if (conv.role) return h('div', { class: 'hq-welcome' }, conv.role.face ? h('span', { class: 'hq-face big', 'data-dept': conv.role.face.department }, ABArt.avatar(conv.role.face)) : null, h('h2', null, conv.role.title),
      h('p', null, 'اكتب طلبك، وسيعمل عليه هذا الموظف بنفس صلاحياتك.'), conv.role.ask ? h('div', { class: 'chips' }, sample(conv.role.ask)) : null);
    return h('div', { class: 'hq-welcome' }, h('span', { class: 'hq-orb', 'aria-hidden': 'true' }, icon('brain')),
      h('h2', null, 'كيف أساعدك' + (me.name ? '، ' : ''), me.name ? h('bdi', null, me.name) : null, '؟'),
      h('p', null, me.dictation ? 'اكتب طلبك كما تتكلم، أو سجّله بصوتك، أو أرفق ملفًا.' : 'اكتب طلبك كما تتكلم، أو أرفق ملفًا.'),
      h('div', { class: 'chips' }, EXAMPLES.map(sample)));
  }
  function sample(t) { return h('button', { class: 'chip', type: 'button', onclick: function () { ui.input.value = t; store(DRAFT, t); ui.syncButtons(); ui.input.focus(); } }, t); }

  function bubble(m, last) {
    var mine = m.direction === 'in';
    var parts = [];
    if (mine) { if (m.text) parts.push(h('p', { class: 'text', dir: 'auto' }, m.text)); } else parts.push(replyBody(m.text));
    if (m.attachments && m.attachments.length) parts.push(h('ul', { class: 'hq-files' }, m.attachments.map(function (f) { return h('li', null, icon(kit.fileIcon(f.name)), h('bdi', null, plain(f.name))); })));
    if (m.files && m.files.length) parts.push(h('ul', { class: 'hq-files' }, m.files.map(function (f) { return h('li', null, fileLink(f)); })));
    if (m.sources && m.sources.length) parts.push(h('details', { class: 'hq-sources' }, h('summary', null, 'المصادر (' + NUM.format(m.sources.length) + ')'), h('ul', null, m.sources.map(function (s) { return h('li', null, h('bdi', null, s.title), s.kind === 'opportunity' ? h('span', { class: 'tag warn' }, 'كلام زائر، غير مؤكد') : null); }))));
    // only the newest question can still be answered; the answer is an ordinary message
    if (last && !conv.waiting) (m.pending || []).forEach(function (p) {
      parts.push(h('div', { class: 'hq-ask', role: 'group', 'aria-label': p.title }, (m.text || '').indexOf(p.title) < 0 ? h('p', null, p.title) : null, // the reply often says it already
       
        (p.options || []).map(function (o) { return h('button', { class: 'btn light', type: 'button', onclick: function () { deliver(o, []); } }, o); })));
    });
    // who really answered, as the records say
    if (m.role && m.role.name !== ORCHESTRATOR) parts.push(h('p', { class: 'ai-meta' }, 'أجاب: ' + m.role.title));
    if (m.failed) parts.push(h('p', { class: 'when err' }, kit.errText(m.failed)), h('button', { class: 'btn light small', type: 'button', onclick: function () { retry(m); } }, 'إعادة الإرسال'));
    else if (m.created_at) parts.push(h('span', { class: 'when' }, kit.clock(m.created_at)));
    return h('div', { class: 'msg ' + (mine ? 'mine' : 'hq-msg') }, h('div', { class: 'bubble' }, parts));
  }
  /** The reply, with a comparison as a real table: a block of lines that begin and end with "|". */
  function replyBody(text) {
    var out = h('div', { class: 'hq-reply' }), plainLines = [], rows = [];
    function cells(line) { return line.trim().replace(/^\||\|$/g, '').split('|').map(function (c) { return c.trim(); }); }
    function flush() {
      if (plainLines.join('').trim()) add(out, kit.aiText(plainLines.join('\n')));
      plainLines = [];
      if (rows.length) add(out, h('div', { class: 'hq-table', tabindex: '0', role: 'region', 'aria-label': 'جدول' }, h('table', null,
        h('thead', null, h('tr', null, rows[0].map(function (c) { return h('th', { scope: 'col', dir: 'auto' }, c); }))),
        h('tbody', null, rows.slice(1).map(function (r) { return h('tr', null, r.map(function (c, i) { return i ? h('td', { dir: 'auto' }, c) : h('th', { scope: 'row', dir: 'auto' }, c); })); })))));
      rows = [];
    }
    String(text || '').split('\n').forEach(function (line) {
      if (/^\s*\|.*\|\s*$/.test(line)) { if (!rows.length) flush(); if (!/^[\s|:-]+$/.test(line)) rows.push(cells(line)); } else { if (rows.length) flush(); plainLines.push(line); }
    });
    flush();
    return out;
  }
  /** A file name as it is: direction marks, which can make "x.exe" read as "x.pdf", are shown as "_". */
  function plain(name) { return String(name || '').replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '_'); }
  function fileLink(f) {
    return h('a', { href: kit.API + 'hq/files/' + f.versionId.split('/').map(encodeURIComponent).join('/'), download: plain(f.name) }, icon('download'), h('bdi', null, plain(f.name)));
  }

  // ---- sending
  function submit() {
    var text = ui.input.value.trim();
    if (conv.waiting || ui.dictating) return;
    if (conv.files.some(function (f) { return f.state === 'up'; })) return kit.toast('انتظر حتى يكتمل رفع المرفقات.', true);
    var files = conv.files.filter(function (f) { return f.state === 'ok'; }).map(function (f) { return f.ref; });
    if (!text && !files.length) return ui.input.focus();
    ui.input.value = '';
    store(DRAFT, '');
    conv.files = [];
    drawTray();
    deliver(text, files);
    ui.input.focus();
  }
  function deliver(text, files) {
    if (conv.waiting) return;
    // the same id goes with every retry, so a request whose answer was lost is never carried out twice
    var m = { direction: 'in', text: text, attachments: files, created_at: new Date().toISOString(), cid: kit.newCid(), to: conv.role ? conv.role.name : null };
    conv.items.push(m);
    post(conv, m);
  }
  function retry(m) {
    if (conv.waiting) return;
    delete m.failed;
    post(conv, m);
  }
  function post(c, m) {
    var w = c.waiting = { slow: false };
    var again = false;
    var timer = setTimeout(function () { w.slow = true; if (visible(c)) draw(); }, 15000);
    draw();
    kit.toBottom();
    var body = { text: m.text, attachments: m.attachments, externalMessageId: m.cid };
    if (c.id) body.conversationId = c.id;
    if (m.to) body.role = m.to; // a retry goes to the same employee
    api('POST', 'hq/chat', body).then(function (d) {
      c.id = d.conversationId; c.loaded = true;
      if (conv === c) store(LAST, c.id);
      // an earlier try of this same message is still being worked on: ask again until its answer is ready
      if (d.inProgress) { again = true; return; }
      c.items.push({ id: d.messageId, direction: 'out', text: d.reply, sources: d.sources, files: d.files, pending: d.pending, role: d.role, created_at: new Date().toISOString() });
    }, function (e) { m.failed = e; }).then(function () {
      clearTimeout(timer);
      if (again) { setTimeout(function () { post(c, m); }, 5000); return; }
      c.waiting = null;
      if (visible(c)) { draw(); kit.toBottom(); }
      else if (!m.failed) kit.toast('وصل رد ' + NAME + '.');
    });
  }

  // ---- attachments: sent as soon as they are chosen, so the message itself goes at once
  function attach(files) {
    files.forEach(function (file) {
      if (conv.files.length >= MAX_FILES) return kit.toast('حتى ' + NUM.format(MAX_FILES) + ' ملفات في الرسالة الواحدة.', true);
      if (!file.size) return kit.toast(ERR.empty, true);
      if (file.size > MAX_FILE) return kit.toast(ERR.hq_file_size, true);
      var f = { file: file, name: file.name || 'صورة.png', state: 'up' };
      conv.files.push(f);
      upload(f);
    });
    drawTray();
  }
  function upload(f) {
    f.state = 'up';
    api('POST', 'hq/attachments?name=' + encodeURIComponent(f.name), f.file).then(function (d) {
      f.ref = { r2Key: d.r2Key, name: d.name, mime: d.mime }; f.state = 'ok'; f.file = null;
    }, function (e) { f.state = 'err'; f.error = e; }).then(drawTray);
  }
  function drawTray() {
    if (!ui) return;
    clear(ui.tray);
    ui.tray.hidden = !conv.files.length;
    conv.files.forEach(function (f) {
      add(ui.tray, h('li', { class: f.state === 'err' ? 'err' : null }, icon(kit.fileIcon(f.name)), h('bdi', null, plain(f.name)),
        f.state === 'up' ? h('span', { class: 'st', role: 'status' }, 'جارٍ الرفع…') : null,
        f.state === 'err' ? h('button', { class: 'link', type: 'button', title: kit.errText(f.error), onclick: function () { upload(f); drawTray(); } }, 'فشل الرفع، أعد المحاولة') : null,
        h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'إزالة ' + f.name, onclick: function () { conv.files = conv.files.filter(function (x) { return x !== f; }); drawTray(); } }, icon('close'))));
    });
    ui.syncButtons();
  }

  // ---- voice: the recording becomes text in the box, to be checked before it is sent
  function dictated(blob, ms) {
    var u = ui;
    if (!u || u.onVoice !== dictated) return;
    u.dictating = true;
    u.note.textContent = 'جارٍ تحويل التسجيل إلى نص…';
    u.note.hidden = false;
    u.syncButtons();
    api('POST', 'hq/voice?ms=' + ms, blob).then(function (d) {
      var ta = u.input;
      ta.value = (ta.value.trim() ? ta.value.trim() + '\n' : '') + d.text;
      store(DRAFT, ta.value);
      u.note.textContent = d.uncertain ? 'النص غير مؤكد. راجعه جيدًا قبل الإرسال.' : 'راجع النص ثم أرسله، خصوصًا الأسماء والأرقام.';
      ta.focus();
    }, function (e) { u.note.hidden = true; kit.toast(kit.errText(e), true); }).then(function () { u.dictating = false; u.syncButtons(); });
  }

  function history() {
    var box = h('div', null, h('p', { class: 'loading' }, 'جارٍ التحميل…'));
    kit.sheet({ title: 'المحادثات السابقة', noFocus: true, body: [box], actions: [{ label: 'إغلاق', cls: 'light', value: 'cancel' }] });
    api('GET', 'hq/conversations').then(function (d) {
      if (!d.results.length) return add(clear(box), h('p', { class: 'sheet-note' }, 'لا توجد محادثات سابقة.'));
      add(clear(box), h('ul', { class: 'list' }, d.results.map(function (x) {
        return h('li', null, h('button', { class: 'main', type: 'button', 'aria-current': x.id === conv.id ? 'true' : null, onclick: function () { kit.dlg.close('link'); if (x.id !== conv.id) open(x.id); } },
          h('span', { class: 'txt' }, h('span', { class: 'name' }, h('bdi', null, x.title || 'محادثة')), h('span', { class: 'meta' }, (CHANNEL[x.channel] ? CHANNEL[x.channel] + ' · ' : '') + kit.ago(x.last_at || x.created_at)))));
      })));
    }, function (e) { add(clear(box), h('p', { class: 'err-msg' }, kit.errText(e))); });
  }

  // ---------------------------------------------------------------- work: approvals, long tasks, tasks, files
  var JOB = { queued: 'في الانتظار', running: 'قيد التنفيذ', stopping: 'يتوقف…', done: 'اكتمل', failed: 'لم يكتمل بسبب خطأ', stopped: 'توقف', refused: 'لم يبدأ' };
  var WHY = { budget: 'بلغ حد الميزانية', time: 'بلغ حد الوقت', cancelled: 'أُوقف بطلب', switched_off: 'الأعمال الثقيلة متوقفة من الإعدادات' };
  var workTimer;
  function showWork(quiet) {
    if (!quiet) kit.render([top('work'), kit.skeleton(3)]);
    // research has its own list; if that one fails, the rest of the page still shows
    var research = api('GET', 'hq/research').then(function (d) { return d.results; }, function () { return []; });
    api('GET', 'hq/summary').then(function (d) { return research.then(function (list) { d.research = list; return d; }); }).then(kit.live(drawWork), kit.live(function (e) { if (!quiet) failed('work', e); }));
  }
  function drawWork(d) {
    var y = window.scrollY;
    kit.render([top('work'),
      d.paused ? h('p', { class: 'banner' }, 'الأعمال في الخلفية متوقفة مؤقتًا. ', h('a', { href: '#/brain/settings' }, 'الإعدادات')) : null,
      kit.sectionTitle('بانتظار موافقتك', d.approvals.length),
      d.approvals.length ? d.approvals.map(approval) : h('p', { class: 'empty-inline' }, 'لا شيء ينتظر موافقتك.'),
      kit.sectionTitle('الأعمال الطويلة', d.jobs.length || null),
      d.jobs.length ? h('ul', { class: 'list' }, d.jobs.map(job)) : h('p', { class: 'empty-inline' }, 'لا توجد أعمال طويلة الآن.'),
      d.research.length ? [kit.sectionTitle('الأبحاث', d.research.length), researchList(d.research.slice(0, 5)),
        d.research.length > 5 ? h('details', { class: 'done-list' }, h('summary', null, 'الأقدم (' + NUM.format(d.research.length - 5) + ')'), researchList(d.research.slice(5))) : null] : null,
      kit.sectionTitle('المهام المفتوحة', d.tasks.length),
      d.tasks.length ? h('ul', { class: 'list' }, d.tasks.map(task)) : h('p', { class: 'empty-inline' }, 'لا مهام مفتوحة.'),
      kit.sectionTitle('أحدث الملفات'),
      d.files.length ? h('ul', { class: 'list' }, d.files.map(function (f) {
        var a = fileLink(f);
        a.className = 'main';
        clear(a);
        add(a, [icon(kit.fileIcon(f.name), 'file-ic'), h('span', { class: 'txt' }, h('span', { class: 'name' }, h('bdi', null, plain(f.name))), h('span', { class: 'meta' }, kit.size(f.bytes) + ' · ' + kit.ago(f.created_at))), icon('download')]);
        return h('li', null, a);
      })) : h('p', { class: 'empty-inline' }, 'لا ملفات بعد.')]);
    window.scrollTo(0, y);
    // while something is running the page keeps itself current, unless a dialog is open or it is in the background
    clearTimeout(workTimer);
    if (d.jobs.some(function (j) { return j.active; })) workTimer = setTimeout(kit.live(function tick() {
      if (document.hidden || kit.dlg.open) { workTimer = setTimeout(kit.live(tick), 15000); return; }
      showWork(true);
    }), 15000);
  }
  function approval(a) {
    function decide(decision, note) {
      return api('POST', 'hq/approvals/' + encodeURIComponent(a.id), { decision: decision, note: note }).then(function () {
        kit.toast(decision === 'approved' ? 'تمت الموافقة.' : 'رُفض الطلب.');
        showWork(true);
      }, function (e) { if (e.code === 'already_decided') showWork(true); throw e; });
    }
    var no = h('button', { class: 'btn block light', type: 'button', onclick: function () {
      var note = h('textarea', { name: 'v', maxlength: '500', rows: '2' });
      kit.sheet({ title: 'رفض الطلب', body: [h('label', null, 'السبب (اختياري)', note)], actions: [{ label: 'رفض', cls: 'danger', value: 'ok', submit: true }, { label: 'إلغاء', cls: 'light', value: 'cancel' }] })
        .then(function (v) { if (v === 'ok') return decide('rejected', note.value.trim()); }).catch(function (e) { kit.toast(kit.errText(e), true); });
    } }, 'رفض');
    return h('section', { class: 'card', 'aria-label': a.title },
      h('b', null, h('bdi', null, a.title)),
      a.detail ? h('p', { class: 'hq-detail', dir: 'auto' }, a.detail) : null,
      h('p', { class: 'ai-meta' }, (a.kind === 'memory_record' ? 'معلومة لذاكرة العقل · ' : '') + (a.requested_by ? a.requested_by + ' · ' : '') + kit.ago(a.created_at)),
      h('div', { class: 'hq-decide' }, kit.busyBtn('موافقة', '', 'جارٍ الحفظ…', function () { return decide('approved'); }), no));
  }
  function job(j) {
    var bits = [JOB[j.status] || j.status, j.stop_reason && WHY[j.stop_reason], typeof j.usd === 'number' ? usd(j.usd) + (j.budget_usd ? ' من ' + usd(j.budget_usd) : '') : null].filter(Boolean);
    return h('li', null, h('button', { class: 'main', type: 'button', onclick: function () { jobSheet(j, bits.join(' · ')); } }, icon('clock', 'proj-ic'), h('span', { class: 'txt' }, h('span', { class: 'name' }, h('bdi', null, j.goal)), h('span', { class: 'meta' }, bits.join(' · ')),
      j.active && j.last_progress ? h('span', { class: 'meta hq-now' }, 'آخر تقدم: ', h('bdi', null, j.last_progress)) : null)),
      j.active && j.status !== 'stopping' ? h('button', { class: 'btn light small hq-stop', type: 'button', onclick: function (e) {
        e.target.disabled = true;
        api('POST', 'hq/jobs/' + encodeURIComponent(j.id) + '/cancel', {}).then(function () { showWork(true); }, function (er) { e.target.disabled = false; kit.toast(kit.errText(er), true); });
      } }, 'إيقاف') : null);
  }
  /** What a long task has done so far, its result and the files it returned. */
  function jobSheet(j, state) {
    var box = h('div', null, h('p', { class: 'loading' }, 'جارٍ التحميل…'));
    kit.sheet({ title: j.goal, noFocus: true, body: [h('p', { class: 'sheet-note' }, state), box], actions: [{ label: 'إغلاق', cls: 'light', value: 'cancel' }] });
    api('GET', 'hq/jobs/' + encodeURIComponent(j.id)).then(function (d) {
      var files = d.artifacts || [], steps = (d.progress || []).slice(-8);
      add(clear(box), [d.summary ? kit.aiText(d.summary) : null,
        files.length ? h('ul', { class: 'hq-files' }, files.map(function (f) { return h('li', null, fileLink({ versionId: 'job/' + f.id, name: f.name }), f.partial ? h('span', { class: 'tag warn' }, 'غير مكتمل') : null); })) : null,
        steps.length ? h('ul', { class: 'hq-steps' }, steps.map(function (s) { return h('li', null, h('span', { class: 'meta' }, kit.clock(s.at)), ' ', h('bdi', null, s.text)); })) : null,
        !d.summary && !files.length && !steps.length ? h('p', { class: 'sheet-note' }, 'لا تفاصيل بعد.') : null]);
    }, function (e) { add(clear(box), h('p', { class: 'err-msg' }, kit.errText(e))); });
  }
  function task(t) {
    var late = t.due_at && Date.parse(t.due_at) < Date.now();
    var tick = h('input', { type: 'checkbox', 'aria-label': 'إنجاز: ' + t.title, onchange: function () {
      tick.disabled = true;
      api('POST', 'hq/tasks/' + encodeURIComponent(t.id) + '/updates', { text: 'أُنجزت من مساحة العمل', status: 'done' }).then(function () { kit.toast('أُنجزت المهمة.'); showWork(true); },
        function (e) { tick.disabled = false; tick.checked = false; kit.toast(kit.errText(e), true); });
    } });
    return h('li', null, h('label', { class: 'tick' }, tick), h('div', { class: 'main hq-row' }, h('span', { class: 'txt' }, h('span', { class: 'name' }, h('bdi', null, t.title)),
      t.due_at ? h('span', { class: 'meta' + (late ? ' hq-late' : '') }, (late ? 'فات موعدها: ' : 'الموعد: ') + kit.date(t.due_at)) : null)));
  }

  // ---------------------------------------------------------------- research: what was found, and what our check of the sources says
  var STATE = { checking: 'يجري فحص المصادر', checked: 'فُحصت المصادر', unchecked: 'لم تُفحص المصادر', invalid: 'لم يُقبل' };
  var MARK = { quote_found: ['ok', 'الاقتباس موجود في المصدر'], not_confirmed: ['warn', 'الاقتباس غير موجود في المصدر'], unchecked: ['', 'لم نتمكن من فحصه'] };
  var OPENED = { opened: 'فُتحت الصفحة', unreadable: 'لا يمكن قراءتها آليًا', not_opened: 'لم تُفتح' };
  function researchList(list) {
    return h('ul', { class: 'list' }, list.map(function (r) {
      var warn = r.counts.notConfirmed;
      return h('li', null, h('a', { class: 'main', href: '#/brain/r/' + encodeURIComponent(r.jobId) }, icon('search', 'proj-ic'),
        h('span', { class: 'txt' }, h('span', { class: 'name' }, h('bdi', null, r.question || 'بحث')), h('span', { class: 'meta' }, (STATE[r.state] || r.state) + (r.finishedAt ? ' · ' + kit.ago(r.finishedAt) : '')),
          warn ? h('span', { class: 'meta hq-late' }, 'يحتاج مراجعة: ' + NUM.format(warn) + ' غير مؤكد') : null), icon('chev')));
    }));
  }
  function showResearch(id) {
    kit.render([top('work'), kit.skeleton(3)]);
    api('GET', 'hq/research/' + encodeURIComponent(id)).then(kit.live(drawResearch), kit.live(function (e) {
      kit.render([top('work'), h('p', { class: 'banner', role: 'alert' }, e.code === 'not_found' ? 'هذا البحث غير موجود أو لا يمكنك رؤيته.' : kit.errText(e)), h('a', { class: 'btn light', href: '#/brain/work' }, 'رجوع إلى الأعمال')]);
    }));
  }
  function drawResearch(d) {
    var c = d.counts, byId = Object.create(null), sections = [];
    d.sources.forEach(function (s) { byId[s.id] = s; });
    d.statements.forEach(function (s) {
      var g = sections.filter(function (x) { return x.name === s.section; })[0];
      if (!g) sections.push(g = { name: s.section, items: [] });
      g.items.push(s);
    });
    var title = h('h2', { class: 'hq-question', dir: 'auto' }, d.question || 'بحث');
    var files = h('button', { class: 'btn light', type: 'button', onclick: function () { jobSheet({ id: d.jobId, goal: d.question || 'بحث' }, STATE[d.state] || ''); } }, 'ملفات البحث وخطواته');
    if (d.state === 'invalid') {
      return kit.render([top('work'), title, h('p', { class: 'banner' }, 'لم يُقبل هذا البحث لأن سجله لا يستوفي شروط التوثيق، لذلك لا تعتمد على نتائجه.'),
        d.problems.length ? h('details', { class: 'hq-sources' }, h('summary', null, 'التفاصيل التقنية'), h('ul', { dir: 'ltr' }, d.problems.map(function (p) { return h('li', null, p); }))) : null, files]);
    }
    kit.render([top('work'), title,
      h('p', { class: 'ai-meta' }, 'المعلومات حتى ' + kit.date(d.asOf)),
      d.state === 'checking' ? h('p', { class: 'chat-note' }, 'ما زلنا نفتح المصادر ونفحصها. افتح الصفحة بعد دقائق لترى النتيجة.') : null,
      d.state === 'unchecked' ? h('p', { class: 'banner' }, 'لم تُفحص المصادر لأن البحث في الإنترنت متوقف من الإعدادات.') : null,
      c.notConfirmed ? h('p', { class: 'banner', role: 'note' }, 'انتبه: عدد الحقائق التي لم نجد اقتباسها في مصدرها: ' + NUM.format(c.notConfirmed) + '. راجعها قبل الاعتماد عليها.') : null,
      h('section', { class: 'card', 'aria-label': 'الخلاصة' }, h('b', null, 'الخلاصة'), kit.aiText(d.answer || ''),
        h('p', { class: 'ai-meta' }, 'حقائق وُجد اقتباسها في المصدر: ' + NUM.format(c.quoteFound) + ' من ' + NUM.format(c.facts) + ' · استنتاجات: ' + NUM.format(c.inferences) + ' · افتراضات: ' + NUM.format(c.assumptions))),
      sections.map(function (g) { return [kit.sectionTitle(g.name), h('ul', { class: 'hq-facts' }, g.items.map(function (s) { return statement(s, byId, d.state); }))]; }),
      d.gaps.length ? [kit.sectionTitle('ما لم نجده'), h('ul', { class: 'card hq-gaps' }, d.gaps.map(function (g) { return h('li', { dir: 'auto' }, g); }))] : null,
      kit.sectionTitle('المصادر', d.sources.length),
      h('ul', { class: 'hq-facts' }, d.sources.map(function (s) {
        return h('li', null, sourceLink(s), h('p', { class: 'ai-meta' }, h('bdi', null, s.publisher), ' · ' + (s.published ? 'نُشر: ' : 'بلا تاريخ نشر'), s.published ? h('bdi', { dir: 'ltr' }, s.published) : null, s.check ? ' · ' + OPENED[s.check] : null));
      })),
      h('p', { class: 'ai-meta hq-foot' }, 'الفحص يثبت أن الكلمات موجودة في الصفحة، ولا يثبت أن المصدر نفسه صحيح أو أن فهمها دقيق.'), files]);
    window.scrollTo(0, 0);
  }
  function sourceLink(s) {
    // the address comes from a research record: only an ordinary web page may become a link
    var to = null;
    try { to = new URL(s.url); } catch (e) { /* not an address */ }
    if (!to || !/^https?:$/.test(to.protocol)) return h('bdi', null, s.title);
    // the title is the page's own claim; the site's name shows where the link really leads
    return [h('a', { href: to.href, target: '_blank', rel: 'noopener noreferrer' }, h('bdi', null, s.title)), h('bdi', { class: 'ai-meta hq-site', dir: 'ltr' }, to.hostname)];
  }
  function statement(s, byId, state) {
    var tag = s.kind === 'inference' ? ['', 'استنتاج'] : s.kind === 'assumption' ? ['', 'افتراض'] : MARK[s.check] || ['', state === 'checking' ? 'قيد الفحص' : 'لم يُفحص'];
    return h('li', null, h('p', { dir: 'auto' }, s.text), h('span', { class: 'tag hq-mark ' + tag[0] }, tag[1]),
      s.basis ? h('p', { class: 'ai-meta' }, (s.kind === 'inference' ? 'كيف استُنتج: ' : 'سبب الافتراض: ') + s.basis) : null,
      s.kind === 'fact' ? h('details', { class: 'hq-sources' }, h('summary', null, 'الاقتباس والمصدر'), s.evidence.map(function (e) {
        var src = byId[e.source];
        return h('div', null, h('blockquote', { dir: 'auto' }, e.quote), src ? sourceLink(src) : null);
      })) : null);
  }

  // ---------------------------------------------------------------- team: the digital employees, as the records show them
  var DEPTS = [['executive', 'الإدارة والتنسيق'], ['engineering', 'الهندسة'], ['commercial', 'التجارية والمالية'], ['research', 'البحث والتطوير'], ['creative', 'التسويق والتصميم'], ['governance', 'الجودة والرقابة']];
  var VIEW3D = 'ab-hq-3d';
  var office = null, officeRoom = null, teamTimer, loadingOffice = null, saidSlow = false;
  function showTeam(quiet) {
    if (!quiet) { office = null; officeRoom = null; kit.render([top('team'), kit.skeleton(4)]); }
    api('GET', 'hq/roles').then(kit.live(drawTeam), kit.live(function (e) { if (!quiet) failed('team', e); }));
    // the page keeps itself current, unless a dialog is open or it is in the background
    clearTimeout(teamTimer);
    teamTimer = setTimeout(kit.live(function tick() {
      if (document.hidden || kit.dlg.open) { teamTimer = setTimeout(kit.live(tick), 20000); return; }
      showTeam(true);
    }), 20000);
  }
  function deptLabel(key) { return DEPTS.concat([['other', 'أخرى']]).filter(function (x) { return x[0] === key || x[0] === 'other'; })[0][1]; }
  /** The departments that have employees, in the company's order. */
  function departments(d) {
    var known = DEPTS.map(function (x) { return x[0]; });
    return DEPTS.concat([['other', 'أخرى']]).map(function (x) {
      return { key: x[0], label: x[1], roles: d.roles.filter(function (r) { return x[0] === 'other' ? known.indexOf(r.department) < 0 : r.department === x[0]; }) };
    }).filter(function (x) { return x.roles.length; });
  }
  function drawTeam(d) {
    if (stored(VIEW3D)) return drawOffice(d);
    var y = window.scrollY;
    var busy = d.roles.filter(function (r) { return r.working; });
    function tiles(list) { return h('ul', { class: 'hq-tiles' }, list.map(function (r) { return tile(r, d.can_edit); })); }
    kit.render([top('team'), viewSwitch(false),
      h('p', { class: 'chat-note' }, 'يختار العقل الموظف المناسب لكل طلب. لا تحتاج إلى إدارتهم.'),
      kit.sectionTitle('يعملون الآن', busy.length || null),
      busy.length ? tiles(busy) : h('p', { class: 'empty-inline' }, 'لا أحد يعمل الآن.'), handovers(d),
      departments(d).map(function (x) {
        return h('section', { class: 'hq-dept', 'data-dept': x.key, 'aria-label': x.label }, kit.sectionTitle(x.label, x.roles.length), tiles(x.roles));
      })]);
    window.scrollTo(0, y);
  }
  var ENDED = { done: 'اكتمل', failed: 'لم يكتمل', refused: 'لم يبدأ، الموظف موقوف', working: 'قيد العمل', handed: 'سُلّم' };
  /** Work passed between employees in the last day, newest first, as the records have it. */
  function handovers(d) {
    var list = d.handovers || [];
    return list.length ? h('section', { class: 'hq-dept', 'aria-label': 'تسليم العمل' }, kit.sectionTitle('تسليم العمل بين الموظفين'), h('ul', { class: 'hq-steps hq-hand' }, list.slice(0, 8).map(function (x) {
      return h('li', null, h('b', null, x.from), ' سلّم ', h('b', null, x.to), ': ' + x.goal + ' ', h('span', { class: 'meta' + (x.status === 'failed' ? ' hq-late' : '') }, (ENDED[x.status] || x.status) + ' · ' + kit.ago(x.at)));
    }))) : null;
  }
  function viewSwitch(in3d) {
    function part(on, label) {
      return h('button', { type: 'button', 'aria-pressed': String(on === in3d), onclick: function () { if (on === in3d) return; store(VIEW3D, on ? '1' : ''); showTeam(); } }, label);
    }
    return h('div', { class: 'hq-view', role: 'group', 'aria-label': 'طريقة العرض' }, part(false, 'عرض عادي'), part(true, 'عرض ثلاثي الأبعاد'));
  }

  // ---- the office: the same employees and states, as rooms and desks (hq-office.js, loaded on first use)
  function loadOffice() {
    if (window.ABOffice) return Promise.resolve();
    if (!loadingOffice) loadingOffice = new Promise(function (ok, no) {
      document.head.appendChild(h('script', { src: '/workspace/hq-office.js', onload: ok, onerror: function () { loadingOffice = null; no(new Error('office')); } }));
    });
    return loadingOffice;
  }
  function flatView(message) { store(VIEW3D, ''); kit.toast(message, true); showTeam(); }
  function drawOffice(d) {
    if (office && office.el.isConnected) return fillOffice(d);
    loadOffice().then(kit.live(function () {
      var o = office = window.ABOffice({ h: h,
        onRoom: function (key) { officeRoom = key; under(o); },
        onPerson: function (r) { memberSheet(r, o.data.can_edit); },
        onLost: kit.live(function () { flatView('توقف العرض ثلاثي الأبعاد على هذا الجهاز. عدنا إلى العرض العادي.'); }),
        // said once: a person who opens the office again wants it as it is
        onSlow: kit.live(function () { if (saidSlow) return; saidSlow = true; flatView('العرض ثلاثي الأبعاد بطيء على هذا الجهاز. عدنا إلى العرض العادي.'); }) });
      if (!o) return flatView('هذا الجهاز لا يدعم العرض ثلاثي الأبعاد.');
      o.status = h('p', { class: 'hq-now-line', role: 'status' });
      o.under = h('div');
      kit.render([top('team'), viewSwitch(true), o.status, o.el, o.under]);
      fillOffice(d);
    }), kit.live(function () { flatView('تعذر تحميل العرض ثلاثي الأبعاد.'); }));
  }
  function fillOffice(d) {
    var o = office, busy = d.roles.filter(function (r) { return r.working; });
    o.data = d;
    var line = busy.length ? 'يعمل الآن: ' + busy.map(function (r) { return r.title; }).join('، ') : 'لا أحد يعمل الآن.';
    if (o.status.textContent !== line) o.status.textContent = line; // said aloud only when it changes
    o.update(departments(d).map(function (x) { return { key: x.key, label: x.label, count: NUM.format(x.roles.length), roles: x.roles }; }));
    under(o);
    // the boards have their own request; without it the office still shows
    api('GET', 'hq/summary').then(kit.live(function (s) { if (office === o) { o.work = s; if (!officeRoom) under(o); } }), function () { /* next refresh */ });
  }
  /** What is under way, what waits for the person, and the month's cost: the same records as «الأعمال» and «الكلفة». */
  function boards(w) {
    function board(href, title, body) { return h('a', { class: 'card hq-board', href: href }, h('b', null, title), body); }
    var active = w.jobs.filter(function (j) { return j.active; }), c = w.costs;
    return h('div', { class: 'hq-boards' },
      board('#/brain/work', 'الأعمال الجارية', active.length ? active.slice(0, 3).map(function (j) {
        return h('span', { class: 'hq-board-row' }, h('bdi', null, j.goal), h('span', { class: 'meta' }, j.last_progress ? ['آخر تقدم: ', h('bdi', null, j.last_progress)] : JOB[j.status]));
      }).concat(active.length > 3 ? h('span', { class: 'meta' }, 'وغيرها: ' + NUM.format(active.length - 3)) : []) : h('span', { class: 'meta' }, w.paused ? 'العمل في الخلفية متوقف مؤقتًا.' : 'لا أعمال طويلة الآن.')),
      board('#/brain/work', 'الموافقات والمهام', [h('span', { class: 'meta' + (w.approvals.length ? ' hq-late' : '') }, w.approvals.length ? waitingText(w.approvals.length) : 'لا شيء ينتظر موافقتك.'), h('span', { class: 'meta' }, 'مهام مفتوحة: ' + NUM.format(w.tasks.length))]),
      c ? board('#/brain/system', 'كلفة هذا الشهر', [h('span', { class: 'meta' }, usd(c.month_usd) + (c.budget_usd ? ' من ' + usd(c.budget_usd) : '، ولم تُحدد ميزانية')),
        c.budget_usd ? h('progress', { max: String(c.budget_usd), value: String(Math.min(c.month_usd, c.budget_usd)), 'aria-hidden': 'true' }) : null]) : null);
  }
  /** Below the picture: what the colours mean, or the people of the open room. */
  function under(o) {
    var room = departments(o.data).filter(function (x) { return x.key === officeRoom; })[0];
    function key(cls, text) { return h('li', null, h('span', { class: 'hq-lamp ' + cls, 'aria-hidden': 'true' }), text); }
    add(clear(o.under), room
      ? [h('div', { class: 'hq-room-head' }, h('h2', null, room.label), h('button', { class: 'btn light small', type: 'button', onclick: function () { o.back(); } }, 'كل الأقسام')),
        h('ul', { class: 'hq-tiles' }, room.roles.map(function (r) { return tile(r, o.data.can_edit); }))]
      : [h('ul', { class: 'hq-key' }, key('on', 'يعمل الآن'), key('', 'متاح'), key('off', 'موقوف')),
        h('p', { class: 'ai-meta' }, 'اضغط على اسم الموظف لفتح بطاقته، أو على اسم القسم للاقتراب منه، واسحب يمينًا أو يسارًا لتدوير الغرف. الحالات من السجل الفعلي.'), handovers(o.data), o.work ? boards(o.work) : null]);
  }
  function memberState(r) {
    if (!r.enabled) return 'موقوف';
    if (r.working) return 'يعمل الآن';
    return r.last_at ? 'آخر عمل: ' + kit.ago(r.last_at) : 'متاح';
  }
  function lamp(r) { return h('span', { class: 'hq-lamp ' + (!r.enabled ? 'off' : r.working ? 'on' : ''), 'aria-hidden': 'true' }); }
  /** One employee: the face, the job and the state, all without opening anything. */
  function tile(r, canEdit) {
    return h('li', null, h('button', { class: 'hq-tile' + (!r.enabled ? ' off' : r.working ? ' on' : ''), type: 'button', 'data-dept': r.department, onclick: function () { memberSheet(r, canEdit); } },
      h('span', { class: 'hq-face' }, ABArt.avatar(r)), h('span', { class: 'name' }, r.title), h('span', { class: 'meta' }, lamp(r), memberState(r))));
  }
  var DID = { refused: 'لم يعمل لأنه موقوف', enabled: 'شُغّل', disabled: 'أُوقف' };
  /** What one employee does, what it did, and the owner's switch. */
  function memberSheet(r, canEdit) {
    var past = h('div', null, h('p', { class: 'loading' }, 'جارٍ التحميل…'));
    var sw = h('input', { type: 'checkbox', role: 'switch', checked: r.enabled, onchange: function () {
      sw.disabled = true;
      api('POST', 'hq/roles/' + encodeURIComponent(r.name), { enabled: sw.checked }).then(function () { kit.toast(sw.checked ? 'شُغّل.' : 'أُوقف.'); load(); if (/^#\/brain\/team$/.test(location.hash)) showTeam(true); },
        function (e) { sw.checked = !sw.checked; kit.toast(kit.errText(e), true); }).then(function () { sw.disabled = false; });
    } });
    var missing = (r.waiting || []).filter(function (w) { return w.code !== 'off'; }); // the switch already says it is off
    function facts(title, list) { return list && list.length ? h('div', { class: 'hq-able' }, h('b', null, title), h('ul', null, list.map(function (t) { return h('li', null, t); }))) : null; }
    kit.sheet({ title: r.title, noFocus: true, body: [
      h('div', { class: 'hq-card-head', 'data-dept': r.department }, h('span', { class: 'hq-face big' + (r.enabled ? '' : ' off') }, ABArt.avatar(r)),
        h('span', null, h('b', null, deptLabel(r.department)), h('span', { class: 'meta' }, lamp(r), memberState(r)))),
      r.mission ? h('p', { class: 'hq-mission' }, r.mission) : null,
      missing.length ? h('div', { class: 'hq-waiting' }, h('b', null, 'ينقصه الآن'), h('ul', null, missing.map(function (w) { return h('li', null, w.text); }))) : null,
      facts('يستطيع', r.can), facts('لا يستطيع', r.cannot),
      r.enabled ? h('button', { class: 'btn block', type: 'button', onclick: function () { talkTo(r); } }, r.name === ORCHESTRATOR ? 'فتح المحادثة' : 'تحدث معه') : null,
      r.ask && r.enabled ? h('button', { class: 'btn light block hq-try', type: 'button', onclick: function () { talkTo(r, r.ask); } }, 'جرّب أن تطلب: «' + r.ask + '»') : null,
      r.approval ? h('p', { class: 'sheet-note' }, r.approval + '.') : null,
      canEdit && !r.always_on ? h('label', { class: 'hq-switch' }, h('span', null, h('b', null, 'متاح للعمل'), h('span', { class: 'meta' }, 'عند إيقافه لا يستخدمه العقل في أي طلب')), sw) : null,
      h('p', { class: 'sheet-note' }, 'أعمال أنجزها خلال ٣٠ يومًا: ' + NUM.format(r.done_30d)), past], actions: [{ label: 'إغلاق', cls: 'light', value: 'cancel' }] });
    function load() {
      return api('GET', 'hq/roles/' + encodeURIComponent(r.name)).then(function (d) {
        add(clear(past), [
          d.jobs.length ? h('ul', { class: 'hq-steps' }, d.jobs.map(function (j) { return h('li', null, h('bdi', null, j.goal), ' ', h('span', { class: 'meta' }, (JOB[j.status] || j.status) + ' · ' + kit.ago(j.at))); })) : null,
          d.history.length ? h('ul', { class: 'hq-steps' }, d.history.map(function (e) { return h('li', null, DID[e.type] || (e.outcome === 'done' ? 'أنجز طلبًا' : 'لم يكتمل الطلب'), ' ', h('span', { class: 'meta' }, kit.ago(e.at))); })) : null,
          !d.jobs.length && !d.history.length ? h('p', { class: 'sheet-note' }, 'لا سجل عمل بعد.') : null]);
      }, function (e) { add(clear(past), h('p', { class: 'err-msg' }, kit.errText(e))); });
    }
    load();
  }

  // ---------------------------------------------------------------- settings
  var USD = new Intl.NumberFormat('ar-IQ', { maximumFractionDigits: 2 });
  function usd(n) { return !n ? 'صفر دولار' : n > 0 && n < 0.01 ? 'أقل من سنت' : USD.format(n) + ' دولار'; }
  function showSettings() {
    kit.render([top('settings'), kit.skeleton(3)]);
    api('GET', 'hq/settings').then(kit.live(drawSettings), kit.live(function (e) { failed('settings', e); }));
  }
  function drawSettings(d) {
    var v = d.values, locked = !d.can_edit;
    function save(key, value) {
      return api('POST', 'hq/settings', { key: key, value: value }).then(function (n) { kit.toast('حُفظ.'); return n; });
    }
    function toggle(key, label, hint) {
      var box = h('input', { type: 'checkbox', role: 'switch', checked: v[key], disabled: locked, onchange: function () {
        box.disabled = true;
        save(key, box.checked).catch(function (e) { box.checked = !box.checked; kit.toast(kit.errText(e), true); }).then(function () { box.disabled = false; });
      } });
      return h('label', { class: 'hq-switch' }, h('span', null, h('b', null, label), hint ? h('span', { class: 'meta' }, hint) : null), box);
    }
    var modes = h('fieldset', { class: 'hq-modes', disabled: locked }, h('legend', null, 'أسلوب العمل'), [['economy', 'اقتصادي', 'أقل كلفة'], ['balanced', 'متوازن', 'المناسب لأغلب الأعمال'], ['maximum', 'أعلى جودة', 'أدق وأعلى كلفة']].map(function (m) {
      return h('label', null, h('input', { type: 'radio', name: 'mode', value: m[0], checked: v['quality.mode'] === m[0], onchange: function () {
        save('quality.mode', m[0]).catch(function (e) { kit.toast(kit.errText(e), true); showSettings(); });
      } }), h('span', null, h('b', null, m[1]), h('span', { class: 'meta' }, m[2])));
    }));
    var money = null;
    if (d.costs) {
      var budget = d.costs.budget_usd, spent = d.costs.month_usd;
      var field = h('input', { type: 'number', name: 'budget', min: '0', max: '10000', step: '1', inputmode: 'decimal', value: String(budget), disabled: locked, dir: 'ltr' });
      money = h('form', { class: 'card', onsubmit: function (e) {
        e.preventDefault();
        var n = Number(field.value);
        if (field.value.trim() === '' || !(n >= 0 && n <= 10000)) return kit.toast(ERR.bad_request, true);
        save('budget.monthly_usd', n).then(kit.live(drawSettings), function (er) { kit.toast(kit.errText(er), true); });
      } }, h('h2', null, 'الكلفة'), h('p', { class: 'hq-cost' }, 'صرف هذا الشهر: ', h('b', null, usd(spent)), budget ? ' من ' + usd(budget) : null, d.costs.reserved_usd ? '، ومحجوز لأعمال جارية: ' + usd(d.costs.reserved_usd) : null),
        budget ? h('progress', { max: String(budget), value: String(Math.min(spent, budget)), 'aria-label': 'المصروف من ميزانية الشهر' }) : h('p', { class: 'banner' }, 'لم تُحدد ميزانية بعد، لذلك لا يستخدم العقل أي نموذج مدفوع.'),
        h('div', { class: 'hq-budget' }, h('label', null, 'الميزانية الشهرية بالدولار', field), locked ? null : h('button', { class: 'btn', type: 'submit' }, 'حفظ')));
    }
    kit.render([top('settings'),
      locked ? h('p', { class: 'chat-note' }, 'يغيّر هذه الإعدادات صاحب الشركة فقط.') : null,
      h('div', { class: 'card' }, modes), money,
      h('ul', { class: 'list' }, h('li', null, h('a', { class: 'main', href: '#/brain/system' }, icon('list', 'proj-ic'), h('span', { class: 'txt' }, h('span', { class: 'name' }, 'الكلفة والمهارات وحالة النظام'), h('span', { class: 'meta' }, 'على ماذا انصرفت الكلفة، وما يستطيع العقل عمله الآن')), icon('chev')))),
      h('div', { class: 'card' },
        toggle('work.background_paused', 'إيقاف العمل في الخلفية', 'يتوقف كل عمل تلقائي، وتبقى المحادثة تعمل'),
        toggle('feature.heavy_tasks', 'الأعمال الثقيلة', 'الدراسات الطويلة وإنشاء الملفات'),
        toggle('feature.automations', 'الأتمتة', 'الأعمال المجدولة والمتكررة')),
      h('details', { class: 'done-list' }, h('summary', null, 'إعدادات متقدمة'), h('div', { class: 'card' },
        toggle('feature.internet_research', 'البحث في الإنترنت'), toggle('feature.deep_research', 'البحث المعمق', 'دراسات من مصادر متعددة، كلفتها أعلى'), toggle('feature.auto_followups', 'متابعة المهام تلقائيًا'), toggle('feature.notifications', 'التنبيهات'),
        h('p', { class: 'ai-meta' }, 'يختار العقل النموذج المناسب لكل طلب تلقائيًا. النماذج المتاحة: ', d.models.length ? h('bdi', { dir: 'ltr' }, d.models.map(function (m) { return m.id; }).join(', ')) : 'لا يوجد')))]);
  }

  // ---------------------------------------------------------------- the month's cost, the skills library, the state of each part
  var PURPOSE = { workspace: 'محادثات مساحة العمل', telegram: 'محادثات تيليجرام', email: 'البريد', sandbox: 'الأعمال الثقيلة', other: 'أعمال أخرى' };
  var PART = { ai: 'الذكاء الاصطناعي', jobs: 'الأعمال الثقيلة', make_files: 'إعداد ملفات Excel وWord', web: 'البحث في الإنترنت', pictures: 'قراءة الصور والملفات الممسوحة', telegram: 'تيليجرام', background: 'العمل في الخلفية', files: 'ملفات الشركة', backup: 'النسخ الاحتياطي' };
  var OFF = { no_provider: 'لا يوجد نموذج مفعّل', no_key: 'لم يُربط بعد', no_budget: 'لم تُحدد ميزانية', budget_reached: 'بلغ حد الميزانية الشهرية', switched_off: 'موقوف من الإعدادات', no_runtime: 'بيئة التنفيذ غير مفعّلة', no_skill: 'لا توجد مهارة معتمدة لهذا العمل بعد', paused: 'متوقف مؤقتًا من الإعدادات', empty: 'لا ملفات بعد', unread: 'لم يُقرأ أي ملف بعد',
    backup_failed: 'فشلت آخر نسخة احتياطية', backup_late: 'لا نسخة كاملة منذ أكثر من يومين', no_backup: 'لا توجد نسخة احتياطية بعد' };
  function showSystem() {
    kit.render([top('settings'), kit.skeleton(3)]);
    // the skills have their own permission and list; if that one fails, the rest of the page still shows
    var skills = api('GET', 'hq/skills').then(function (d) { return d.results; }, function () { return null; });
    api('GET', 'hq/system').then(function (d) { return skills.then(function (list) { d.skills = list; return d; }); }).then(kit.live(drawSystem), kit.live(function (e) { failed('system', e); }));
  }
  function drawSystem(d) {
    kit.render([top('settings'),
      h('div', { class: 'hq-room-head' }, h('h2', null, 'الكلفة والمهارات وحالة النظام'), h('a', { class: 'btn light small', href: '#/brain/settings' }, 'الإعدادات')),
      d.live ? null : h('p', { class: 'chat-note' }, 'هذه بيئة التجربة. أرقامها وحالتها منفصلة عن النظام الفعلي.'),
      kit.sectionTitle('حالة النظام'), h('ul', { class: 'list' }, d.parts.map(part)),
      d.costs ? [kit.sectionTitle('كلفة هذا الشهر'), costCard(d.costs)] : null,
      kit.sectionTitle('مكتبة المهارات', d.skills && d.skills.length),
      d.skills && d.skills.length && !d.skills.some(function (s) { return s.realRuns > 0; }) ? h('p', { class: 'chat-note' }, 'لم تُستخدم أي مهارة في عمل فعلي بعد. ما فُحص كان في جلسات التطوير وبمحتوى مخترع.') : null,
      d.skills ? d.skills.length ? h('ul', { class: 'list' }, d.skills.map(function (s) { return skill(s, d.live); })) : h('p', { class: 'empty-inline' }, 'لا مهارات بعد.') : h('p', { class: 'empty-inline' }, 'تعذر تحميل المهارات.')]);
  }
  function part(p) {
    var bits = [p.why === 'failures' ? 'يعمل، وفشلت ' + NUM.format(p.failed) + ' من رسائله خلال ٧ أيام' : p.why ? OFF[p.why] || 'لا يعمل' : p.key === 'files' ? 'يستطيع العقل قراءة ' + NUM.format(p.readable) + ' من أصل ' + NUM.format(p.total) : 'جاهز',
      p.scans ? NUM.format(p.scans) + ' ممسوحة ضوئيًا لا يقرؤها بعد' : null, p.key === 'jobs' && p.failed ? 'لم يكتمل ' + NUM.format(p.failed) + ' خلال ٧ أيام' : null,
      p.last_at ? (p.key === 'backup' ? 'آخر نسخة كاملة: ' : 'آخر عمل: ') + kit.ago(p.last_at) : p.last_at === null && p.why !== 'no_backup' ? (p.key === 'backup' ? 'لا نسخة كاملة بعد' : 'لم يعمل بعد') : null].filter(Boolean);
    return h('li', null, h('div', { class: 'main hq-row' }, h('span', { class: 'hq-lamp ' + (p.state === 'ok' ? 'on' : p.state === 'problem' ? 'off' : ''), 'aria-hidden': 'true' }),
      h('span', { class: 'txt' }, h('span', { class: 'name' }, PART[p.key] || p.key), h('span', { class: 'meta' + (p.state === 'problem' ? ' hq-late' : '') }, bits.join(' · ')))));
  }
  function costCard(c) {
    function table(title, list, name) {
      if (!list || !list.length) return null;
      return [h('h3', null, title), h('ul', { class: 'hq-bars' }, list.map(function (r) {
        return h('li', null, h('span', null, name ? name(r) : h('bdi', null, r.key)), h('b', null, usd(r.usd)), h('progress', { max: String(c.spent_usd), value: String(Math.min(r.usd, c.spent_usd)), 'aria-hidden': 'true' }));
      }))];
    }
    return h('div', { class: 'card' },
      h('p', { class: 'hq-cost' }, 'صُرف: ', h('b', null, usd(c.spent_usd)), c.budget_usd ? ' من ' + usd(c.budget_usd) : '، ولم تُحدد ميزانية', c.reserved_usd ? '، ومحجوز لأعمال جارية: ' + usd(c.reserved_usd) : null),
      c.purposes.length ? table('على ماذا', c.purposes, function (r) { return PURPOSE[r.key] || PURPOSE.other; }) : h('p', { class: 'sheet-note' }, 'لم يُصرف شيء هذا الشهر.'),
      table('أكثر الأعمال كلفة', c.jobs.map(function (j) { return { key: j.goal, usd: j.usd }; })),
      c.models.length ? h('details', { class: 'done-list' }, h('summary', null, 'تفاصيل أكثر'), table('حسب المشروع', c.projects), table('حسب الشخص', c.people), table('حسب النموذج', c.models)) : null);
  }
  function skill(s, live) {
    var state = s.realRuns > 0 ? 'أعمال فعلية أنجزتها: ' + NUM.format(s.realRuns) : s.tested ? 'مجرّبة ببيانات وهمية فقط' : 'لم تُجرّب بعد';
    return h('li', null, h('details', { class: 'hq-skill' }, h('summary', null, h('span', { class: 'txt' }, h('span', { class: 'name' }, h('bdi', null, s.title)), h('span', { class: 'meta' }, state + (s.status === 'approved' ? ' · معتمدة' : ' · غير معتمدة بعد')))),
      s.does ? h('p', null, s.does) : null,
      s.tested ? h('p', null, h('b', null, 'ما جُرّب: '), s.tested) : null,
      s.notTested ? h('p', null, h('b', null, 'ما لم يُجرّب: '), s.notTested) : null,
      s.lastCheck ? h('p', null, h('b', null, 'آخر فحص بمحتوى مخترع، في جلسة تطوير: '), kit.date(s.lastCheck.at) + '. ' + s.lastCheck.checks.join('، ') + '.')
        : s.lastCheck === null ? h('p', null, 'لم تُفحص هذه النسخة بعد.') : null,
      s.status !== 'approved' ? h('p', { class: 'ai-meta' }, live ? 'لا يستخدمها العقل قبل اعتمادها.' : 'تعمل في بيئة التجربة فقط، ولا يستخدمها النظام الفعلي قبل اعتمادها.') : null));
  }

  return { on: on, name: function () { return (on() && me.name) || ''; }, start: start, show: show, homeCard: homeCard, homeTeam: homeTeam };
};
