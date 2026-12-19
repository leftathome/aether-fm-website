// Aether FM - "why this played" card + flag button (aether-fm-hmt6.5)
//
// Click an aired song on the stream timeline: the card (GET /timeline/item/{play_id}/why) opens under it with
// plain-words sentences and, for a logged-in listener, a small form to flag it ("this should not have played").
// A logged-out listener sees the card and no button. Story scenes are never clickable.
//
// Classic script (no modules, no build), like stream-timeline.js: window.WhyCard in the browser, module.exports in
// Node tests. The pure functions have no DOM access. All text is written with textContent, never innerHTML.
// The widget itself (stream-timeline.js) is untouched: it is vendored byte-identical into the admin dashboard.

(function (root, factory) {
    'use strict';
    var api = factory();
    if (typeof module === 'object' && module.exports) {
        module.exports = api;
    }
    if (root) {
        root.WhyCard = api;
    }
})(typeof window !== 'undefined' ? window : null, function () {
    'use strict';

    var UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    var KINDS = [
        { value: 'anachronistic', label: 'Wrong for the era' },
        { value: 'wrong_recording', label: 'Wrong recording' },
        { value: 'wrong_version', label: 'Wrong version (remix, live, edit)' },
        { value: 'not_this_station', label: 'Does not fit this station' }
    ];
    var NOTE_MAX = 200;

    // 'play:<uuid>' -> the uuid; anything else (planned slots, scenes) -> null.
    function playIdOf(itemId) {
        if (typeof itemId !== 'string' || itemId.indexOf('play:') !== 0) {
            return null;
        }
        var id = itemId.slice(5);
        return UUID.test(id) ? id : null;
    }

    // An aired song only: the class string is the widget's own (stl-k-<kind> stl-s-<source>).
    function isCardItem(itemId, className) {
        var cls = ' ' + (className || '') + ' ';
        return playIdOf(itemId) !== null && cls.indexOf(' stl-k-song ') >= 0 && cls.indexOf(' stl-s-actual ') >= 0;
    }

    function flagLine(count) {
        if (!count || count < 1) {
            return '';
        }
        return count + (count === 1 ? ' listener flagged' : ' listeners flagged') + ' this song.';
    }

    // The card as the page shows it. canFlag needs a login and a song.
    function viewOf(card, loggedIn) {
        var canFlag = !!loggedIn && card.kind === 'song';
        return {
            sentences: card.sentences || [],
            flagLine: flagLine(card.flags && card.flags.count),
            canFlag: canFlag,
            kinds: canFlag ? KINDS.slice() : []
        };
    }

    // Fixed wording: nothing the server sends is echoed into the page.
    function flagResultText(status, body) {
        if (status === 201) {
            return 'Thanks, flagged. The station owner will look at it.';
        }
        if (status === 200 && body && body.status === 'already_flagged') {
            return 'You already flagged this one that way.';
        }
        if (status === 429) {
            return 'You have used your 20 flags for today.';
        }
        if (status === 401) {
            return 'Please sign in to flag a song.';
        }
        return 'That did not go through. Please try again later.';
    }

    function el(doc, tag, cls, text) {
        var n = doc.createElement(tag);
        if (cls) {
            n.className = cls;
        }
        if (text !== undefined) {
            n.textContent = text;
        }
        return n;
    }

    function renderCard(doc, panel, card, loggedIn, submitFlag) {
        var view = viewOf(card, loggedIn);
        panel.textContent = '';
        panel.appendChild(el(doc, 'h3', 'why-title', 'Why this played'));
        view.sentences.forEach(function (s) {
            panel.appendChild(el(doc, 'p', 'why-line', s));
        });
        if (view.flagLine) {
            panel.appendChild(el(doc, 'p', 'why-flags', view.flagLine));
        }
        if (view.canFlag) {
            var form = el(doc, 'form', 'why-flag-form');
            var select = el(doc, 'select', 'why-flag-kind');
            select.setAttribute('aria-label', 'What is wrong');
            view.kinds.forEach(function (k) {
                var o = el(doc, 'option', '', k.label);
                o.value = k.value;
                select.appendChild(o);
            });
            var note = el(doc, 'input', 'why-flag-note');
            note.type = 'text';
            note.maxLength = NOTE_MAX;
            note.placeholder = 'Optional note (only the station owner sees it)';
            var button = el(doc, 'button', 'why-flag-button', 'Flag this song');
            button.type = 'submit';
            var result = el(doc, 'p', 'why-flag-result');
            result.setAttribute('aria-live', 'polite');
            form.appendChild(select);
            form.appendChild(note);
            form.appendChild(button);
            form.addEventListener('submit', function (ev) {
                ev.preventDefault();
                button.disabled = true;
                submitFlag(select.value, note.value).then(function (text) {
                    result.textContent = text;
                    button.disabled = false;
                });
            });
            panel.appendChild(form);
            panel.appendChild(result);
        }
    }

    // Wire the card to a timeline host. opts: apiBase, isLoggedIn() -> bool, fetch (default window.fetch).
    function attach(host, opts) {
        var doc = host.ownerDocument;
        var doFetch = opts.fetch || function (u, o) { return fetch(u, o); };
        var panel = el(doc, 'div', 'why-card');
        panel.hidden = true;
        panel.setAttribute('role', 'region');
        panel.setAttribute('aria-label', 'Why this played');
        host.parentNode.insertBefore(panel, host.nextSibling);

        function open(playId) {
            var url = opts.apiBase + '/timeline/item/' + playId + '/why';
            return doFetch(url, { credentials: 'include' })
                .then(function (r) { return r.ok ? r.json() : Promise.reject(new Error('card HTTP ' + r.status)); })
                .then(function (card) {
                    renderCard(doc, panel, card, opts.isLoggedIn(), function (kind, note) {
                        return doFetch(opts.apiBase + '/timeline/item/' + playId + '/flag', {
                            method: 'POST',
                            credentials: 'include',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ kind: kind, note: note || null })
                        }).then(function (r) {
                            return r.json().catch(function () { return {}; }).then(function (b) {
                                return flagResultText(r.status, b);
                            });
                        }, function () { return flagResultText(0, {}); });
                    });
                    panel.hidden = false;
                })
                .catch(function () {
                    panel.textContent = 'The card is not available right now.';
                    panel.hidden = false;
                });
        }

        function clipOf(target) {
            while (target && target !== host) {
                if (target.getAttribute && target.getAttribute('data-id')) {
                    return target;
                }
                target = target.parentNode;
            }
            return null;
        }
        function activate(target) {
            var clip = clipOf(target);
            if (clip && isCardItem(clip.getAttribute('data-id'), clip.className)) {
                open(playIdOf(clip.getAttribute('data-id')));
            }
        }
        host.addEventListener('click', function (ev) { activate(ev.target); });
        host.addEventListener('keydown', function (ev) {
            if (ev.key === 'Enter' || ev.key === ' ') {
                ev.preventDefault();
                activate(ev.target);
            }
        });
        return { open: open, panel: panel };
    }

    // The widget redraws on every setItems: make the clickable clips reachable by keyboard each time.
    function decorate(host) {
        var clips = host.querySelectorAll('[data-id]');
        for (var i = 0; i < clips.length; i++) {
            var c = clips[i];
            if (isCardItem(c.getAttribute('data-id'), c.className)) {
                c.setAttribute('tabindex', '0');
                c.setAttribute('role', 'button');
                c.setAttribute('aria-label', 'Why this played: ' + (c.title || 'song'));
                c.classList.add('why-clickable');
            }
        }
    }

    return {
        playIdOf: playIdOf,
        isCardItem: isCardItem,
        flagLine: flagLine,
        viewOf: viewOf,
        flagResultText: flagResultText,
        attach: attach,
        decorate: decorate
    };
});
