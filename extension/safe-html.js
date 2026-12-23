(function () {
  const ENTITIES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

  function esc(value) {
    return String(value ?? '').replace(/[&<>"']/g, (char) => ENTITIES[char]);
  }

  function safeHref(value) {
    try {
      const url = new URL(String(value ?? ''));
      return ['http:', 'https:'].includes(url.protocol) ? url.href : '';
    } catch {
      return '';
    }
  }

  window.ZGM_HTML = { esc, safeHref };
})();
