/**
 * protocol-switch.js — the WebSocket / Polling toggle.
 *
 * Drop-in for any chat page:
 *     <div id="protocol-switch"></div>
 *     ProtocolSwitch.mount(document.getElementById('protocol-switch'), chatClient);
 *
 * The choice is remembered in localStorage, so the phone keeps the same
 * protocol after a reload.
 */
(function () {
  'use strict';

  const STORAGE_KEY = 'protocol';

  function saved() {
    return localStorage.getItem(STORAGE_KEY) === 'polling' ? 'polling' : 'websocket';
  }

  function mount(container, chatClient) {
    container.classList.add('proto-switch');
    container.innerHTML =
      '<button type="button" data-p="websocket">WebSocket</button>' +
      '<button type="button" data-p="polling">Polling</button>';

    function select(protocol) {
      localStorage.setItem(STORAGE_KEY, protocol);
      for (const b of container.querySelectorAll('button')) {
        b.classList.toggle('active', b.dataset.p === protocol);
      }
      chatClient.setProtocol(protocol);
    }

    container.addEventListener('click', function (e) {
      const b = e.target.closest('button');
      if (b && b.dataset.p !== chatClient.protocol) select(b.dataset.p);
    });

    select(saved());
  }

  window.ProtocolSwitch = { mount: mount, saved: saved };
})();
