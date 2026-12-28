// Aether FM - listener story progress card (aether-fm-21gb.6) on the profile page.
//
// Flow: GET /session/me/progress. Anything but a 200 (the API flag is off, the listener is logged out, the network
// failed) leaves the page's placeholder card as it is, so the site follows the server's flag. On a 200 the card shows
// each episode as a chart of its beats: a heard beat with the scene's title, a beat not heard yet with only its hint
// (the server sends nothing else for those). Two kinds of reset: one episode, or all progress, each behind a confirm
// step. All server text is written with textContent, never innerHTML.
//
// Classic script (no modules, no build), like request-line.js: window.ProgressCard in the browser, module.exports in
// Node tests.

(function (root, factory) {
    'use strict';
    var api = factory();
    if (typeof module === 'object' && module.exports) {
        module.exports = api;
    }
    if (root) {
        root.ProgressCard = api;
    }
})(typeof window !== 'undefined' ? window : null, function () {
    'use strict';

    // "episode-zero" -> "Episode Zero".
    function episodeTitle(id) {
        return String(id || '').split(/[-_\s]+/).filter(Boolean).map(function (w) {
            return w.charAt(0).toUpperCase() + w.slice(1);
        }).join(' ') || 'Other scenes';
    }

    // The words on one beat of the chart.
    function nodeText(n) {
        if (n.heard) {
            return 'Heard: ' + (n.title || 'a scene');
        }
        return n.hint ? 'Not heard yet. ' + n.hint : 'Not heard yet.';
    }

    function resetResultText(status) {
        if (status === 200) {
            return 'Done. Your progress is reset.';
        }
        if (status === 503) {
            return 'The station is busy. Please try again in a moment.';
        }
        if (status === 401 || status === 403) {
            return 'Please sign in again.';
        }
        return 'That did not go through. Please try again later.';
    }

    // Episodes in the server's order, each with its beats; beats without an episode last.
    function groupByEpisode(view) {
        var order = (view.episodes || []).slice();
        var groups = {};
        (view.nodes || []).forEach(function (n) {
            var key = n.episode || '';
            if (!groups[key]) {
                groups[key] = [];
                if (key === '' || order.indexOf(key) < 0) {
                    order.push(key);
                }
            }
            groups[key].push(n);
        });
        return order.filter(function (k) { return groups[k]; }).map(function (k) {
            return { id: k, nodes: groups[k] };
        });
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

    function attach(host, opts) {
        var doc = host.ownerDocument;
        var base = opts.apiBase + '/session/me/progress';
        var doFetch = opts.fetch || function (u, o) { return fetch(u, o); };
        var result = el(doc, 'p', 'pc-result');
        result.setAttribute('aria-live', 'polite');
        result.setAttribute('tabindex', '-1'); // focus lands here after a reset redraws the card

        // A reset button that first asks; the confirm and cancel are real buttons.
        function resetControl(label, scope, episode) {
            var box = el(doc, 'div', 'pc-reset');
            var ask = el(doc, 'button', 'btn-secondary pc-reset-ask', label);
            ask.type = 'button';
            var confirmRow = el(doc, 'div', 'pc-confirm');
            confirmRow.hidden = true;
            var question = el(doc, 'span', 'pc-confirm-text', scope === 'all'
                ? 'Forget all your story progress? This cannot be undone.'
                : 'Forget your progress in ' + episodeTitle(episode) + '? This cannot be undone.');
            var yes = el(doc, 'button', 'btn-danger pc-confirm-yes', 'Yes, reset');
            yes.type = 'button';
            var no = el(doc, 'button', 'btn-secondary pc-confirm-no', 'Cancel');
            no.type = 'button';
            [question, yes, no].forEach(function (n) { confirmRow.appendChild(n); });
            ask.addEventListener('click', function () { confirmRow.hidden = false; ask.hidden = true; });
            no.addEventListener('click', function () { confirmRow.hidden = true; ask.hidden = false; ask.focus(); });
            yes.addEventListener('click', function () {
                yes.disabled = true;
                var body = scope === 'all' ? { scope: 'all' } : { scope: 'episode', episode: episode };
                doFetch(base + '/reset', {
                    method: 'POST',
                    credentials: 'include',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(body)
                }).then(function (r) {
                    result.textContent = resetResultText(r.status);
                    if (r.status === 200) {
                        // The redraw removes the focused button: put focus on the result line.
                        return load().then(function () { result.focus(); });
                    }
                    yes.disabled = false;
                    return null;
                }, function () {
                    result.textContent = resetResultText(0);
                    yes.disabled = false;
                });
            });
            [ask, confirmRow].forEach(function (n) { box.appendChild(n); });
            return box;
        }

        function render(view) {
            host.textContent = '';
            host.appendChild(el(doc, 'h3', '', 'Story Progression'));
            var groups = groupByEpisode(view);
            if (!groups.length) {
                host.appendChild(el(doc, 'p', 'pc-empty', 'No story scenes yet. Keep listening.'));
            }
            groups.forEach(function (g) {
                var sec = el(doc, 'section', 'pc-episode');
                sec.appendChild(el(doc, 'h4', '', episodeTitle(g.id)));
                var list = el(doc, 'ol', 'pc-chart');
                list.setAttribute('aria-label', episodeTitle(g.id) + ' scenes, in story order');
                var step = {};
                g.nodes.forEach(function (n, i) { step[n.node] = i + 1; });
                g.nodes.forEach(function (n) {
                    var li = el(doc, 'li', 'pc-node ' + (n.heard ? 'pc-heard' : 'pc-unheard'), nodeText(n));
                    var after = (n.requires || []).filter(function (r) { return step[r]; }).map(function (r) { return step[r]; });
                    if (after.length) {
                        li.appendChild(el(doc, 'span', 'pc-after', 'after step ' + after.join(' and ')));
                    }
                    list.appendChild(li);
                });
                sec.appendChild(list);
                if (g.id) {
                    sec.appendChild(resetControl('Reset this episode', 'episode', g.id));
                }
                host.appendChild(sec);
            });
            host.appendChild(resetControl('Reset all progress', 'all'));
            host.appendChild(result);
        }

        function load() {
            return doFetch(base, { credentials: 'include' }).then(function (r) {
                if (r.status !== 200) {
                    return null; // 404: off on the API; 401: logged out. The placeholder stays.
                }
                return r.json().then(function (view) {
                    render(view);
                    return view;
                }).catch(function () { return null; }); // a 200 with a bad body: the placeholder stays
            }, function () { return null; });
        }

        return load();
    }

    return {
        episodeTitle: episodeTitle,
        nodeText: nodeText,
        resetResultText: resetResultText,
        groupByEpisode: groupByEpisode,
        attach: attach
    };
});
