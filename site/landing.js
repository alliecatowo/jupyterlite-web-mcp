(function () {
  'use strict';

  function hasWebMcp() {
    try {
      return (
        typeof document !== 'undefined' &&
        !!document.modelContext &&
        typeof document.modelContext.registerTool === 'function'
      );
    } catch (_err) {
      return false;
    }
  }

  function updateCapabilityBanner() {
    var pill = document.getElementById('capability-pill');
    var pillText = document.getElementById('capability-pill-text');
    var card = document.getElementById('capability-card');
    var title = document.getElementById('capability-title');
    var tag = document.getElementById('capability-tag');
    var body = document.getElementById('capability-body');
    if (!pill || !pillText || !card || !title || !tag || !body) {
      return;
    }

    if (hasWebMcp()) {
      pill.dataset.state = 'available';
      card.dataset.state = 'available';
      pillText.textContent = 'WebMCP API detected in this browser';
      title.textContent = 'WebMCP support detected';
      tag.textContent = '22 tools';
      body.textContent =
        'The notebook can register tools for a compatible agent. Open the Agent panel to check registration. The sample uses a built-in example.';
    } else {
      pill.dataset.state = 'unavailable';
      card.dataset.state = 'unavailable';
      pillText.textContent = 'No browser WebMCP API';
      title.textContent = 'Local example ready';
      tag.textContent = 'No key needed';
      body.textContent =
        'This browser lacks document.modelContext. You can still review a built-in proposal and run Python locally with Pyodide.';
    }
  }

  // The API can exist even if this browser blocks worker registration.
  function updateRuntimeNote() {
    var note = document.getElementById('capability-runtime');
    if (!note) {
      return;
    }
    var isolated = false;
    var sab = false;
    var worker = false;
    try {
      isolated = window.crossOriginIsolated === true;
      sab = typeof window.SharedArrayBuffer !== 'undefined';
      worker = !!(navigator && navigator.serviceWorker);
    } catch (_err) {
      /* Treat an unreadable environment as unsupported. */
    }
    if (isolated && sab) {
      note.hidden = true;
      note.setAttribute('data-runtime-support', 'full');
      return;
    }
    if (worker) {
      note.setAttribute('data-runtime-support', 'fallback');
      note.textContent =
        'Python compatibility mode. Shared memory is unavailable here. Python may start ' +
        'slowly or fail to start if service workers are blocked. Save before reloading.';
    } else {
      note.setAttribute('data-runtime-support', 'limited');
      note.textContent =
        'Python may not run here. This browser has neither cross-origin isolation nor service ' +
        'workers (private browsing can disable them). Try a normal window in a current ' +
        'Chrome, Edge, Firefox or Safari. Reading proposals and exports still work.';
    }
    note.hidden = false;
  }

  function initThemeToggle() {
    var btn = document.getElementById('theme-toggle');
    if (!btn) {
      return;
    }

    function currentTheme() {
      var explicit = document.documentElement.getAttribute('data-theme');
      if (explicit === 'dark' || explicit === 'light') {
        return explicit;
      }
      if (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) {
        return 'dark';
      }
      return 'light';
    }

    function syncButton() {
      var dark = currentTheme() === 'dark';
      btn.setAttribute('aria-pressed', dark ? 'true' : 'false');
      btn.setAttribute('aria-label', dark ? 'Switch to light theme' : 'Switch to dark theme');
    }

    syncButton();
    btn.addEventListener('click', function () {
      var next = currentTheme() === 'dark' ? 'light' : 'dark';
      document.documentElement.setAttribute('data-theme', next);
      try {
        window.localStorage.setItem('jl-webmcp-theme', next);
      } catch (_err) {
        /* Ignore storage errors in private/restricted browsers. */
      }
      syncButton();
    });
  }

  function initStageTabs() {
    var tablist = document.querySelector('.stage-tabs');
    if (!tablist) {
      return;
    }
    var tabs = Array.prototype.slice.call(tablist.querySelectorAll('[role="tab"]'));
    var panels = Array.prototype.slice.call(document.querySelectorAll('[data-stage-panel]'));

    function activate(tab, focusTab) {
      var key = tab.getAttribute('data-stage-tab');
      tabs.forEach(function (t) {
        var selected = t === tab;
        t.setAttribute('aria-selected', selected ? 'true' : 'false');
        t.tabIndex = selected ? 0 : -1;
        t.classList.toggle('is-active', selected);
      });
      panels.forEach(function (panel) {
        panel.hidden = panel.getAttribute('data-stage-panel') !== key;
      });
      if (focusTab) {
        tab.focus();
      }
    }

    document.querySelectorAll('[data-preview]').forEach(function (button) {
      button.addEventListener('click', function () {
        var tab = document.getElementById('stage-tab-' + button.dataset.preview);
        activate(tab, true);
      });
    });

    tabs.forEach(function (tab, index) {
      tab.addEventListener('click', function () {
        activate(tab, false);
      });
      tab.addEventListener('keydown', function (event) {
        var nextIndex = null;
        if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
          nextIndex = (index + 1) % tabs.length;
        } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
          nextIndex = (index - 1 + tabs.length) % tabs.length;
        } else if (event.key === 'Home') {
          nextIndex = 0;
        } else if (event.key === 'End') {
          nextIndex = tabs.length - 1;
        }
        if (nextIndex !== null) {
          event.preventDefault();
          activate(tabs[nextIndex], true);
        }
      });
    });
  }

  function initCopyButton() {
    var btn = document.getElementById('copy-install-btn');
    var snippet = document.getElementById('install-snippet');
    var status = document.getElementById('copy-status');
    if (!btn || !snippet) {
      return;
    }
    var resetTimer = null;

    function announce(buttonText, srText) {
      btn.textContent = buttonText;
      if (status) {
        status.textContent = srText;
      }
      if (resetTimer !== null) {
        clearTimeout(resetTimer);
      }
      resetTimer = setTimeout(function () {
        btn.textContent = 'Copy';
      }, 2200);
    }

    btn.addEventListener('click', function () {
      var text = snippet.textContent ? snippet.textContent.trim() : '';
      if (!text) {
        return;
      }
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        navigator.clipboard
          .writeText(text)
          .then(function () {
            announce('Copied', 'Install commands copied to clipboard.');
          })
          .catch(function () {
            announce('Select to copy', 'Clipboard unavailable; select the install commands manually.');
          });
      } else {
        announce('Select to copy', 'Clipboard unavailable; select the install commands manually.');
      }
    });
  }

  updateCapabilityBanner();
  updateRuntimeNote();
  initThemeToggle();
  initStageTabs();
  initCopyButton();
})();
