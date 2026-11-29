"""One JSON decoder for every body this project fetches.

URA serves `Content-Type: application/json` with no `charset`, so `requests`
sets `Response.encoding` to utf-8 on its own. That matters more than it looks:
`Response.json()` only runs its own UTF-8 detection when `encoding` is *unset*,
so with it set the body goes through `Response.text`, which decodes with
`errors="replace"`. URA's feed is almost entirely ASCII but carries the odd
CP1252 byte — 0xC9 for the "É" in `VERDÉ JOO CHIAT` (batch 3) and `ENCHANTÉ`
(batch 2) — and those arrived as U+FFFD and were stored that way, giving
`VERD? JOO CHIAT`: wrong on screen, and unfindable by searching for the name.

Decoding strictly as UTF-8 and falling back to CP1252 *only for the bytes the
UTF-8 decoder rejects* recovers those characters while leaving genuine
multi-byte UTF-8 untouched. The two obvious alternatives are both wrong:
decoding the whole body as CP1252 would mojibake any real UTF-8 in it, and
`errors="replace"` is what destroyed the character in the first place.

Applied to every source rather than just URA. The header behaviour is the same
for all of them, the cost is nil, and a rule applied in one place and not
another is how this project has acquired bugs before (§5 and §7).
"""

from __future__ import annotations

import codecs
import json
import logging
from typing import Any

import requests

log = logging.getLogger(__name__)

_HANDLER = "cp1252_fallback"


def _cp1252_fallback(err: UnicodeError):
    """Decode just the rejected bytes as CP1252, then carry on in UTF-8.

    `errors="replace"` on the inner decode too: five byte values are undefined
    in CP1252, and a source must degrade rather than crash the run.
    """
    if not isinstance(err, UnicodeDecodeError):
        raise err
    bad = bytes(err.object[err.start:err.end])
    recovered = bad.decode("cp1252", errors="replace")
    log.debug("recovered %r as %r (not valid UTF-8)", bad, recovered)
    return recovered, err.end


codecs.register_error(_HANDLER, _cp1252_fallback)


def decode_body(raw: bytes) -> str:
    """UTF-8, with stray CP1252 bytes recovered rather than replaced."""
    return raw.decode("utf-8", errors=_HANDLER)


def json_body(response: requests.Response) -> Any:
    """`response.json()`, minus the character-destroying decode.

    Call this instead of `.json()` everywhere. The signature is deliberately
    the response itself, so a call site can't accidentally keep using `.text`.
    """
    return json.loads(decode_body(response.content))
