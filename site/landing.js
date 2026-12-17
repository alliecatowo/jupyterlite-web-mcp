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
      title.textContent = 'Ready for browser agents (22 tools)';
      tag.textContent = 'document.modelContext';
      body.textContent =
        'Opening any sample notebook registers 22 live WebMCP tools for a compatible browser agent. ' +
        'This page never summons an agent automatically—you can also run the deterministic local proposal walkthrough right away.';
    } else {
      pill.dataset.state = 'unavailable';
      card.dataset.state = 'unavailable';
      pillText.textContent = 'No browser WebMCP API detected — local walkthrough ready';
      title.textContent = 'Browser-only mode (no agent API in this browser)';
      tag.textContent = 'No key needed';
      body.textContent =
        'This browser does not expose document.modelContext, so no external agent can attach to this tab. ' +
        'Python execution (Pyodide), cell editing, comments, access locks, and the deterministic proposal diff walkthrough all run locally right now.';
    }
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
  initThemeToggle();
  initStageTabs();
  initCopyButton();
})();
