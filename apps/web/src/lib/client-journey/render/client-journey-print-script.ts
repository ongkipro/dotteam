// The one fixed inline script of the public `UI-09` document (`B04-L1-04`):
// it reveals the `Print PDF` button (hidden without JavaScript, where it
// could do nothing), prints on click, and opens every collapsed detail before
// printing so the printed version is complete. It reads and sends nothing.
// Allowed by its SHA-256 hash in the `/p/*` CSP; preview mode omits it
// (`B04-L1-05`). Never interpolate a runtime value into this string; after
// any edit, update `CLIENT_JOURNEY_PRINT_SCRIPT_CSP_SOURCE` to the value
// tests/unit/client-journey-styles.test.ts prints.

/** `id` of the print button the script enables. */
export const CLIENT_JOURNEY_PRINT_BUTTON_ID = "cj-print";

export const CLIENT_JOURNEY_PRINT_SCRIPT = `(function () {
  "use strict";
  var button = document.getElementById("${CLIENT_JOURNEY_PRINT_BUTTON_ID}");
  window.addEventListener("beforeprint", function () {
    var details = document.querySelectorAll("details");
    for (var i = 0; i < details.length; i += 1) details[i].open = true;
  });
  if (!button) return;
  button.hidden = false;
  button.addEventListener("click", function () {
    window.print();
  });
})();`;

/**
 * CSP `script-src` source of `CLIENT_JOURNEY_PRINT_SCRIPT` (`'sha256-<base64>'`
 * of its UTF-8 bytes); tests/unit/client-journey-styles.test.ts recomputes it.
 */
export const CLIENT_JOURNEY_PRINT_SCRIPT_CSP_SOURCE = "'sha256-qWFqilX7FijhpxPqbdEqZL9y+Vd2UdzrvG4CEECIRiU='";
