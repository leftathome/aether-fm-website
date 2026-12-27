// Aether FM - request line box (aether-fm-tlm0.4): a logged-in adult listener sends the DJ a short message
// (track A: their words may air, the DJ replies) or a request/dedication (track B: only a song read airs).
//
// Flow: GET /request-line/consent. A 404 (REQUEST_LINE_ENABLED off on the API) or 401 (logged out) keeps the box
// hidden, so the site follows the server's flag. Without a current consent the box shows the consent text first;
// then the form, and the listener's own messages with "don't air it". Nothing airs from here: the station owner
// approves every reply. All text is written with textContent, never innerHTML; server text shown is the policy
// text from the consent endpoint and the listener's own words.
//
// Classic script (no modules, no build), like why-card.js: window.RequestLine in the browser, module.exports in
// Node tests.

(function (root, factory) {
    'use strict';
    var api = factory();
    if (typeof module === 'object' && module.exports) {
        module.exports = api;
    }
    if (root) {
        root.RequestLine = api;
    }
})(typeof window !== 'undefined' ? window : null, function () {
    'use strict';

    var BODY_MAX = 280;
    var NAME_MAX = 40;
    var TOWN_MAX = 60;

    // Fixed wording for every answer of POST /request-line/messages.
    function sendResultText(status) {
        if (status === 201) {
            return 'Sent. The station owner reads every message before anything airs; check back here to see where it is.';
        }
        if (status === 429) {
            return 'That is your 3 messages for today. Try again tomorrow.';
        }
        if (status === 403) {
            return 'Please accept the request-line terms first.';
        }
        if (status === 422) {
            return 'That did not fit: check the message and pick a song from the list.';
        }
        if (status === 401) {
            return 'Please sign in again.';
        }
        return 'That did not go through. Please try again later.';
    }

    // The request body for POST /request-line/messages, or null when there is nothing to send.
    function messageBody(track, fields) {
        var name = (fields.name || '').trim().slice(0, NAME_MAX);
        var town = (fields.town || '').trim().slice(0, TOWN_MAX);
        var out = { track: track };
        if (name) {
            out.on_air_name = name;
        }
        if (town) {
            out.town = town;
        }
        if (track === 'A') {
            var body = (fields.body || '').trim();
            if (!body || body.length > BODY_MAX) {
                return null;
            }
            out.body = body;
        } else {
            if (!fields.slotId) {
                return null;
            }
            out.slot_id = fields.slotId;
        }
        return out;
    }

    // One line per own message: what they sent and where it is now.
    function messageLine(m) {
        var what = m.track === 'A' ? '"' + (m.body || '') + '"' : 'Request: ' + (m.song ? m.song.artist + ' - ' + m.song.title : 'a song');
        return what + ' - ' + m.label;
    }

    function canWithdraw(m) {
        return ['received', 'held', 'writing', 'rendered', 'awaiting_owner', 'approved'].indexOf(m.status) >= 0;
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

    function checkbox(doc, labelText) {
        var label = el(doc, 'label', 'rl-check');
        var box = el(doc, 'input');
        box.type = 'checkbox';
        label.appendChild(box);
        label.appendChild(el(doc, 'span', '', ' ' + labelText));
        return { label: label, box: box };
    }

    function attach(host, opts) {
        var doc = host.ownerDocument;
        var base = opts.apiBase + '/request-line';
        var doFetch = opts.fetch || function (u, o) { return fetch(u, o); };

        function call(method, path, body) {
            var o = { method: method, credentials: 'include' };
            if (body) {
                o.headers = { 'Content-Type': 'application/json' };
                o.body = JSON.stringify(body);
            }
            return doFetch(base + path, o);
        }

        function json(r) {
            return r.json().catch(function () { return {}; });
        }

        function renderConsent(text) {
            host.textContent = '';
            host.appendChild(el(doc, 'h3', 'rl-title', 'Call the request line'));
            text.paragraphs.forEach(function (p) {
                host.appendChild(el(doc, 'p', 'rl-consent-line', p));
            });
            var adult = checkbox(doc, 'I am 18 or older.');
            var words = checkbox(doc, 'My words may be read on air (on-air message). Leave unticked for requests and dedications only.');
            var remember = checkbox(doc, text.remember_me);
            var accept = el(doc, 'button', 'rl-accept', 'I agree');
            accept.type = 'button';
            var result = el(doc, 'p', 'rl-result');
            result.setAttribute('aria-live', 'polite');
            [adult.label, words.label, remember.label, accept, result].forEach(function (n) { host.appendChild(n); });
            accept.addEventListener('click', function () {
                if (!adult.box.checked) {
                    result.textContent = 'You must be 18 or older to use the request line.';
                    return;
                }
                accept.disabled = true;
                call('PUT', '/consent', {
                    version: text.version,
                    adult: true,
                    air_words: !!words.box.checked,
                    remember_me: !!remember.box.checked
                }).then(function (r) {
                    accept.disabled = false;
                    return r.ok ? json(r).then(renderBox) : (result.textContent = 'That did not go through. Please try again later.');
                });
            });
        }

        function renderBox(text) {
            host.textContent = '';
            host.appendChild(el(doc, 'h3', 'rl-title', 'Call the request line'));
            host.appendChild(el(doc, 'p', 'rl-note', text.ai_disclosure + ' The station owner approves everything before it airs.'));
            var form = el(doc, 'form', 'rl-form');
            var body = null;
            var songs = el(doc, 'select', 'rl-song');
            songs.setAttribute('aria-label', 'Song to request');
            if (text.consent.air_words) {
                body = el(doc, 'textarea', 'rl-body');
                body.maxLength = BODY_MAX;
                body.setAttribute('aria-label', 'Your message to the DJ');
                body.placeholder = 'Your message to the DJ (' + BODY_MAX + ' characters). Leave empty to request a song instead.';
                form.appendChild(body);
            }
            form.appendChild(songs);
            var name = el(doc, 'input', 'rl-name');
            name.maxLength = NAME_MAX;
            name.placeholder = 'First name to say on air (optional)';
            var town = el(doc, 'input', 'rl-town');
            town.maxLength = TOWN_MAX;
            town.placeholder = 'Your Bay Area town (optional)';
            var send = el(doc, 'button', 'rl-send', 'Send');
            send.type = 'submit';
            [name, town, send].forEach(function (n) { form.appendChild(n); });
            var result = el(doc, 'p', 'rl-result');
            result.setAttribute('aria-live', 'polite');
            var list = el(doc, 'ul', 'rl-list');
            host.appendChild(form);
            host.appendChild(result);
            host.appendChild(el(doc, 'p', 'rl-help', text.help));
            host.appendChild(list);

            call('GET', '/songs').then(function (r) { return r.ok ? json(r) : { songs: [] }; }).then(function (d) {
                var none = el(doc, 'option', '', (d.songs || []).length ? 'Request a song coming up...' : 'No request slots open right now');
                none.value = '';
                songs.appendChild(none);
                (d.songs || []).forEach(function (s) {
                    var o = el(doc, 'option', '', s.artist + ' - ' + s.title);
                    o.value = s.slot_id;
                    songs.appendChild(o);
                });
            });

            form.addEventListener('submit', function (ev) {
                ev.preventDefault();
                var hasWords = body && body.value.trim();
                var payload = messageBody(hasWords ? 'A' : 'B', {
                    body: hasWords ? body.value : '', slotId: songs.value, name: name.value, town: town.value
                });
                if (!payload) {
                    result.textContent = text.consent.air_words ? 'Write a message or pick a song.' : 'Pick a song.';
                    return;
                }
                send.disabled = true;
                call('POST', '/messages', payload).then(function (r) {
                    send.disabled = false;
                    result.textContent = sendResultText(r.status);
                    if (r.status === 201 && body) {
                        body.value = '';
                    }
                    refreshList(list);
                }, function () {
                    send.disabled = false;
                    result.textContent = sendResultText(0);
                });
            });
            refreshList(list);
        }

        function refreshList(list) {
            return call('GET', '/messages').then(function (r) { return r.ok ? json(r) : { messages: [] }; }).then(function (d) {
                list.textContent = '';
                (d.messages || []).forEach(function (m) {
                    var li = el(doc, 'li', 'rl-item', messageLine(m));
                    if (m.help) {
                        li.appendChild(el(doc, 'p', 'rl-help', m.help));
                    }
                    if (canWithdraw(m)) {
                        var b = el(doc, 'button', 'rl-withdraw', "Don't air it");
                        b.type = 'button';
                        b.addEventListener('click', function () {
                            call('POST', '/messages/' + m.message_id + '/withdraw').then(function () { refreshList(list); });
                        });
                        li.appendChild(b);
                    }
                    list.appendChild(li);
                });
            });
        }

        host.hidden = true;
        return call('GET', '/consent').then(function (r) {
            if (!r.ok) {
                return null; // 404: the request line is off on the API; 401: logged out
            }
            return json(r).then(function (text) {
                host.hidden = false;
                if (text.consent && text.consent.current) {
                    renderBox(text);
                } else {
                    renderConsent(text);
                }
                return text;
            });
        }, function () { return null; });
    }

    return {
        sendResultText: sendResultText,
        messageBody: messageBody,
        messageLine: messageLine,
        canWithdraw: canWithdraw,
        attach: attach
    };
});
