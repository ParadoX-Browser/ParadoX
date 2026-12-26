'use strict';
(function () {
  /* Japanese is the source language: UI strings in the code are
   Japanese and double as translation keys (see src/i18n.js), so
   this dictionary is intentionally empty — every key falls back
   to itself. It exists so the locale layout is obvious when
   adding another language next to en.js. */
  const ParadoxLocaleJa = {};

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = ParadoxLocaleJa;
  }
  if (typeof window !== 'undefined') {
    window.ParadoxLocaleJa = ParadoxLocaleJa;
  }
})();
