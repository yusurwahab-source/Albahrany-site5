/* ==========================================================================
   Request form settings — the ONLY file to edit for the form.

   The form sends each request to the website's own server ("endpoint"), which
   saves it with any attachments, gives the visitor a reference number and shows
   it in the dashboard. The page says "received" only when the server confirms
   that the request was saved.

   If the server cannot be reached (or answers with an error), nothing is said to
   be sent: the visitor sees the request as text and can send it themselves by
   WhatsApp or email, using the number and address below (both already published
   on this website).
   ========================================================================== */
window.ALBAHRANY_FORM = {
  endpoint: '/api/requests',

  // Cloudflare Turnstile (spam protection). The public site key only — never the secret.
  // It loads on the public domain only; staging and local previews run without it
  // (the server still requires it in production).
  turnstileSiteKey: /(^|\.)albahranygroup\.com$/.test(location.hostname) ? '0x4AAAAAAGglwT_xkMtwihlB' : '',

  // limits (the server enforces the same ones)
  maxFiles: 5,
  maxFileMB: 10,
  maxTotalMB: 25,

  // hand-off when the server cannot be reached
  whatsappNumber: '9647734114077',
  handoffEmail: 'Mahmood@albahranygroup.com'
};
