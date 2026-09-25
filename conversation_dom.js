'use strict';

/**
 * ChatGPT changes message wrapper classes regularly. Keep role discovery and
 * text extraction in one place, anchored on role metadata and accessible labels.
 */
globalThis.ChatGPTConversationDOM = (() => {
  const ROLE_SELECTOR = '[data-message-author-role], [data-conversation-role]';
  const BODY_HINT_SELECTOR = '.markdown, .prose';
  const TEXT_EXCLUSIONS = [
    '[data-conversation-role]',
    '[aria-hidden="true"]',
    '[hidden]',
    'button',
    '[role="button"]',
    'nav',
    'script',
    'style',
    'svg',
    'textarea',
    'input',
    'select',
    '.tts-icon-container',
    '[data-testid*="toolbar"]',
    '[data-testid*="message-actions"]'
  ].join(',');
  const ROLE_LABELS = {
    assistant: /^ChatGPT said\s*:/i,
    user: /^You said\s*:/i
  };
  const messageIds = new WeakMap();
  let nextMessageId = 1;

  function normalizeText(value) {
    return (value || '')
      .replace(/\u00a0/g, ' ')
      .replace(/\u200b/g, '')
      .replace(/\r\n?/g, '\n')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n[ \t]+/g, '\n')
      .replace(/[ \t]{2,}/g, ' ')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  function inferRole(marker) {
    if (!marker) return null;

    const role = marker.getAttribute('data-message-author-role') || marker.getAttribute('data-conversation-role');
    if (role === 'assistant' || role === 'user') return role;

    if (marker.tagName === 'H4') {
      const label = normalizeText(marker.textContent);
      if (ROLE_LABELS.assistant.test(label)) return 'assistant';
      if (ROLE_LABELS.user.test(label)) return 'user';
    }

    return null;
  }

  function cloneText(root) {
    if (!root || typeof root.cloneNode !== 'function') return '';

    const clone = root.cloneNode(true);
    clone.querySelectorAll(TEXT_EXCLUSIONS).forEach(element => element.remove());
    clone.querySelectorAll('h4').forEach(element => {
      if (inferRole(element)) element.remove();
    });

    const rawText = clone.innerText || clone.textContent || '';
    return normalizeText(rawText).replace(/^(ChatGPT said:|You said:)\s*/i, '').trim();
  }

  function getMessageText(container) {
    if (!container) return '';

    const body = container.matches(BODY_HINT_SELECTOR)
      ? container
      : container.querySelector(BODY_HINT_SELECTOR);
    const bodyText = cloneText(body);
    return bodyText || cloneText(container);
  }

  function containsAnotherRoleMarker(container, marker) {
    for (const candidate of container.querySelectorAll(ROLE_SELECTOR)) {
      if (candidate !== marker) return true;
    }

    for (const heading of container.querySelectorAll('h4')) {
      if (heading !== marker && inferRole(heading)) return true;
    }

    return false;
  }

  function resolveMessageContainer(marker, role) {
    if (!marker) return null;

    const explicitRole = marker.getAttribute('data-message-author-role');
    if (explicitRole) return explicitRole === role ? marker : null;

    const markerRole = inferRole(marker);
    if (markerRole && markerRole !== role) return null;

    // A non-heading data-conversation-role marker may itself wrap the message.
    if (marker.tagName !== 'H4' && (marker.querySelector(BODY_HINT_SELECTOR) || cloneText(marker))) {
      return marker;
    }

    let current = marker.parentElement;
    let articleFallback = null;
    let depth = 0;

    while (current && current !== document.body && depth < 16) {
      depth++;

      if (containsAnotherRoleMarker(current, marker)) break;

      const enclosingRoleContainer = current.closest('[data-message-author-role]');
      if (enclosingRoleContainer) {
        return enclosingRoleContainer.getAttribute('data-message-author-role') === role
          ? enclosingRoleContainer
          : null;
      }

      if (current.querySelector(BODY_HINT_SELECTOR) || getMessageText(current)) {
        return current;
      }

      if (current.tagName === 'ARTICLE') articleFallback = current;
      current = current.parentElement;
    }

    return articleFallback;
  }

  function resolveLegacyTextNode(node, role) {
    const heading = node.parentElement && node.parentElement.closest('h4');
    if (heading && inferRole(heading) === role) {
      return resolveMessageContainer(heading, role);
    }

    let current = node.parentElement;
    let articleFallback = null;
    let depth = 0;

    while (current && current !== document.body && depth < 16) {
      depth++;

      if (containsAnotherRoleMarker(current, node.parentElement)) break;
      if (current.querySelector(BODY_HINT_SELECTOR) || getMessageText(current)) return current;
      if (current.tagName === 'ARTICLE') articleFallback = current;
      current = current.parentElement;
    }

    return articleFallback;
  }

  function legacyRoleNodes(role) {
    const label = role === 'assistant' ? 'ChatGPT said:' : 'You said:';
    const results = [];

    try {
      const xpath = `//text()[contains(., '${label}')]`;
      const iterator = document.evaluate(
        xpath,
        document,
        null,
        XPathResult.UNORDERED_NODE_ITERATOR_TYPE,
        null
      );
      let node;
      let visited = 0;
      while ((node = iterator.iterateNext()) && visited < 500) {
        visited++;
        results.push(node);
      }
    } catch (error) {
      // A malformed or partially replaced document can invalidate an iterator.
    }

    return results;
  }

  function messageRecord(container, role) {
    if (!messageIds.has(container)) {
      messageIds.set(container, container.getAttribute('data-message-id') || `dom-message-${nextMessageId++}`);
    }

    return {
      role,
      container,
      messageId: messageIds.get(container),
      text: getMessageText(container)
    };
  }

  function findMessagesForNode(node, role) {
    const start = node && node.nodeType === Node.ELEMENT_NODE
      ? node
      : node && node.parentElement;
    if (!start || !role) return [];

    const explicitContainer = start.closest(`[data-message-author-role="${role}"]`);
    if (explicitContainer) return [messageRecord(explicitContainer, role)];

    const subtreeMarkers = [
      ...start.querySelectorAll(ROLE_SELECTOR),
      ...Array.from(start.querySelectorAll('h4')).filter(heading => inferRole(heading))
    ].filter(marker => inferRole(marker) === role);
    if (subtreeMarkers.length > 1) {
      return findMessages(role).filter(message =>
        start.contains(message.container) || message.container.contains(start)
      );
    }

    let current = start;
    let depth = 0;
    while (current && current !== document.body && depth < 16) {
      depth++;

      const markers = Array.from(current.querySelectorAll(ROLE_SELECTOR));
      const headings = Array.from(current.querySelectorAll('h4')).filter(heading => inferRole(heading));
      const candidates = new Set(markers.concat(headings).filter(marker => inferRole(marker) === role));

      if (candidates.size === 1) {
        const marker = candidates.values().next().value;
        if (!containsAnotherRoleMarker(current, marker)) {
          const container = resolveMessageContainer(marker, role);
          if (container) return [messageRecord(container, role)];
        }
      } else if (candidates.size > 1) {
        break;
      }

      current = current.parentElement;
    }

    const legacyHeading = start.closest('h4');
    if (legacyHeading && inferRole(legacyHeading) === role) {
      const container = resolveMessageContainer(legacyHeading, role);
      return container ? [messageRecord(container, role)] : [];
    }

    return [];
  }

  function findMessages(role = null) {
    const requestedRoles = role ? [role] : ['user', 'assistant'];
    const byContainer = new Map();

    requestedRoles.forEach(requestedRole => {
      const selector = `[data-message-author-role="${requestedRole}"], [data-conversation-role="${requestedRole}"]`;
      const markers = new Set(document.querySelectorAll(selector));

      document.querySelectorAll('h4').forEach(heading => {
        if (inferRole(heading) === requestedRole) markers.add(heading);
      });

      const hasSemanticMarkers = markers.size > 0;
      markers.forEach(marker => {
        const container = resolveMessageContainer(marker, requestedRole);
        if (container && !byContainer.has(container)) {
          byContainer.set(container, requestedRole);
        }
      });

      // XPath is a last-resort compatibility path; avoid rescanning a modern
      // conversation tree on every streaming mutation when role markers exist.
      if (!hasSemanticMarkers) {
        legacyRoleNodes(requestedRole).forEach(node => {
          const container = resolveLegacyTextNode(node, requestedRole);
          if (container && !byContainer.has(container)) {
            byContainer.set(container, requestedRole);
          }
        });
      }
    });

    return Array.from(byContainer.entries())
      .sort(([a], [b]) => {
        if (a === b) return 0;
        const relation = a.compareDocumentPosition(b);
        if (relation & Node.DOCUMENT_POSITION_FOLLOWING) return -1;
        if (relation & Node.DOCUMENT_POSITION_PRECEDING) return 1;
        return 0;
      })
      .map(([container, messageRole]) => messageRecord(container, messageRole));
  }

  return Object.freeze({ findMessages, findMessagesForNode, getMessageText });
})();
