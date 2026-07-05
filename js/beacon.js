// Aether FM - exact completion beacon (Delivery Substrate T11).
//
// WHAT: watches an hls.js instance and, when an INSERT plays through to its last
// fragment, POSTs an authoritative played-through beacon to /session/me/events.
// That row (source=client_beacon, completion=100) is the exact completion signal;
// the server-side T9 heuristic (last-segment fetch) is the fallback the read side
// dedupes against.
//
// WHY a client beacon: the SERVER sees a fetch of the last segment, but a fetch is
// not proof of PLAYBACK (a player may prefetch, then the listener skips). Only the
// player knows a fragment was actually rendered through, so the exact completion
// must come from here.
//
// DETECTION HEURISTIC (documented, best-effort):
//   - A per-session INSERT fragment has a URL path of the form
//     /session/{sid}/{asset}/{seg}. The shared "bed" fragments do NOT match that
//     shape. So a fragment is an insert iff its path matches INSERT_PATH_RE.
//   - hls.js fires FRAG_CHANGED as each fragment STARTS playing. We treat an insert
//     as "played through" at the moment playback transitions FROM that insert's
//     fragments TO a non-insert (bed) fragment, OR to a fragment of a DIFFERENT
//     insert asset. At that transition the PREVIOUS fragment was the insert's last
//     one to actually play, so we beacon for the previous insert's asset.
//   - asset_id is the {asset} path component. slot_id is NOT present in the URL, so
//     it is omitted (the endpoint treats slot_id as optional and the read side
//     dedupes on user_id+asset_id).
//
// LIMITATIONS (documented, best-effort):
//   - Final-insert / stream-end: completion is detected only on the transition AWAY
//     from an insert fragment. If an insert is the LAST thing played before the tab
//     or stream closes, NO transition occurs, so NO beacon fires. The server-side T9
//     segment heuristic (last-segment fetch -> scene_completed) backstops that case.
//   - Native HLS (Safari/iOS): the FRAG_CHANGED hook is unavailable, so this file
//     attaches nothing there and the T9 heuristic is the only completion signal
//     (see index.html's native-HLS branch).
//
// This is best-effort and defensive: any error (parse, fetch) is swallowed so the
// beacon never disrupts playback. There is no automated browser test for this file;
// the ENDPOINT it calls is unit-tested in beacon_test.go.

(function () {
  "use strict";

  var BEACON_URL = "https://api.radioaether.org/session/me/events";

  // Matches a per-session insert fragment path and captures the {asset} component:
  //   /session/<sid>/<asset>/<seg>
  // The shared bed fragments use a different path and will not match.
  var INSERT_PATH_RE = /^\/session\/[^/]+\/([^/]+)\/[^/]+$/;

  // fragPathname returns the pathname for a fragment URL, or null when the URL is
  // missing or cannot be parsed. Splitting parse from match (see assetFromPath) lets
  // the caller tell "parsed, but a bed fragment" apart from "no usable URL": the
  // former is a real transition off an insert, the latter must be IGNORED (Fix 3) so
  // a null/unparseable mid-insert frag.url is not mistaken for "back on the bed" and
  // does not fire a premature/duplicate beacon. Defensive: never throws.
  function fragPathname(url) {
    if (!url) {
      return null;
    }
    try {
      // Resolve relative/absolute uniformly, then expose the pathname only.
      return new URL(url, window.location.origin).pathname;
    } catch (e) {
      return null;
    }
  }

  // assetFromPath returns the {asset} component for an insert fragment pathname, or
  // null when the pathname is a shared bed fragment (i.e. parsed but not an insert).
  function assetFromPath(path) {
    var m = INSERT_PATH_RE.exec(path);
    return m ? decodeURIComponent(m[1]) : null;
  }

  // sendBeacon POSTs the played-through completion for one insert asset. credentials
  // are included so the session cookie authenticates the request. Errors are
  // swallowed (best-effort): a failed beacon must never break playback, and the
  // server-side T9 heuristic still records a (lower-priority) completion.
  function sendBeacon(assetID) {
    try {
      fetch(BEACON_URL, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type: "played_through", asset_id: assetID }),
      }).catch(function () {
        /* swallow: best-effort */
      });
    } catch (e) {
      /* swallow: best-effort */
    }
  }

  // attach wires the completion detection onto an hls.js instance. Hls is the
  // global hls.js constructor (passed in so this file does not assume load order).
  function attach(hls, Hls) {
    if (!hls || !Hls || !Hls.Events) {
      return;
    }

    // The asset of the insert currently playing, or null while on the bed. When it
    // changes from a non-null asset to a different value (bed or another insert),
    // the PREVIOUS asset just finished its last played fragment -> beacon it.
    var currentInsertAsset = null;

    hls.on(Hls.Events.FRAG_CHANGED, function (_evt, data) {
      var url = data && data.frag ? data.frag.url : null;
      var path = fragPathname(url);
      if (path === null) {
        // No usable/parseable fragment URL. We cannot tell a bed fragment from an
        // insert one, so IGNORE this event rather than treat it as "back on the bed"
        // (which, mid-insert, would fire a premature/duplicate beacon). The transition
        // is detected on the next fragment whose URL we CAN parse.
        return;
      }
      var asset = assetFromPath(path);

      if (asset === currentInsertAsset) {
        // Still within the same insert (or still on the bed): nothing to do.
        return;
      }

      // We transitioned. If we were on an insert, it just played through to the
      // fragment before this transition -> emit its completion exactly once.
      if (currentInsertAsset !== null) {
        sendBeacon(currentInsertAsset);
      }
      currentInsertAsset = asset; // may be null (back on the bed) or a new insert
    });
  }

  // Expose a tiny namespace the page wires up after creating its Hls instance.
  window.AetherBeacon = { attach: attach };
})();
