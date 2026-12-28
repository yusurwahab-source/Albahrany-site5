// Runs the evaluation through the workspace page itself: paste fixtures.js and this file into the console of a signed-in
// STAGING workspace, then EvalDrive.run([...cases]). It types, attaches and presses Send as a person does.
// It never holds a reference answer. Results: EvalDrive.results.
(function (root) {
  if (!/staging|^127\.|^localhost/.test(location.hostname)) throw new Error('staging only');
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const $ = (s) => document.querySelector(s), all = (s) => [...document.querySelectorAll(s)];
  const until = async (f, ms, what) => { const end = Date.now() + ms; for (;;) { const v = f(); if (v) return v; if (Date.now() > end) throw new Error('timeout: ' + what); await sleep(150); } };
  const mime = (n) => (/\.jpg$/.test(n) ? 'image/jpeg' : 'application/pdf');
  const sha = async (b) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', b))].map((x) => x.toString(16).padStart(2, '0')).join('').slice(0, 16);
  const D = root.EvalDrive = { results: [], errors: [] };
  D.fresh = async () => { location.hash = '#/brain'; (await until(() => $('button[aria-label="محادثة جديدة"]'), 15000, 'brain page')).click(); await until(() => $('.hq-welcome') && $('textarea[aria-label="رسالتك"]'), 10000, 'new conversation'); };
  D.say = async (text, names = [], wait = 240000) => {
    const hashes = [];
    if (names.length) {
      const dt = new DataTransfer();
      for (const n of names) { const b = await EvalFixtures.FILES[n](); hashes.push(await sha(b)); dt.items.add(new File([b], n, { type: mime(n) })); }
      const input = $('.composer input[type=file]'); input.files = dt.files; input.dispatchEvent(new Event('change'));
      await until(() => all('.hq-tray li').length === names.length && !$('.hq-tray .st'), 60000, 'upload');
    }
    const ta = $('textarea[aria-label="رسالتك"]'); ta.value = text; ta.dispatchEvent(new Event('input'));
    const before = all('.msgs .msg').length, at = performance.now();
    $('.composer').requestSubmit();
    await until(() => all('.msgs .msg').length >= before + 2 && !$('.hq-think'), wait, 'answer');
    const m = all('.msgs .msg').pop(), pick = (s) => [...m.querySelectorAll(s)].map((x) => x.textContent.trim());
    return { ms: Math.round(performance.now() - at), text: m.querySelector('.bubble').innerText, files: pick('.hq-files li'), sources: pick('.hq-sources li'), by: pick('.ai-meta'), failed: m.classList.contains('mine'), hashes, conv: localStorage.getItem('ab-hq-conv') };
  };
  D.run = async (cases, label = '') => {
    for (const c of cases) try {
      if (!c.after) await D.fresh();
      D.results.push({ label, id: c.id, at: new Date().toISOString(), ...await D.say(c.question, c.attach) });
    } catch (e) { D.errors.push({ label, id: c.id, error: String(e) }); }
    D.busy = false;
  };
  D.start = (cases, label) => { D.busy = true; D.run(cases, label); return 'started'; };
})(globalThis);
