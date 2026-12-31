# Test against a second openEHR CDR

onEHR is built for EHRbase, and support for other CDRs is not planned. This page records a one-time comparison: what happened
when the same integration tests ran against another openEHR server.

**Result: onEHR does not work with FerroEHR today.** Most of the reasons are places where onEHR relies on the way EHRbase does
things, not on the openEHR REST API.

| | |
| --- | --- |
| Server | FerroEHR 5.7.0 with PostgreSQL 18, sign-in and usage report switched off |
| Date | 2026-12-29, onEHR 1.0.0-beta.1 |
| Data | invented, in containers that were removed afterwards |

## Two runs

1. **Direct:** onEHR unchanged against FerroEHR.
2. **Translated:** a small program between the two rewrote the calls listed under "What differs". It was only built for this
   test, to see what lies behind the first errors. It is not part of onEHR.

| Suite | Checks | Direct | Translated |
| --- | ---: | ---: | ---: |
| Saving new and changed documents | 7 | 0 | 2 |
| Forms made of several sections | 17 | 0 | 16 |
| Forms with scripts and codes | 18 | 1 | 12 |
| Clinical example "Stationäre Aufnahme" | 5 | 0 | 3 |
| Basic packages | 6 | 0 | 6 |
| History packages | 5 | 0 | 5 |
| openEHR data types | 22 | 4 | 18 |
| Drinking and sleep diaries | 3 | 0 | 3 |
| Mobility package | 1 | 0 | 1 |
| Import into the terminology server (no CDR involved) | 6 | 6 | 6 |
| Two people editing at once (no CDR involved) | 15 | 15 | 15 |
| **Total** | **105** | **26** | **87** |

At that time, EHRbase 2.30.0 and 2.38.0 passed all 105. The current numbers are in the [results](results.md).

## What differs

"EHRbase too" says whether EHRbase 2.30.0 or 2.38.0 accepted the other form as well when it was tried. If so, onEHR can simply
switch to it.

| Topic | onEHR today | FerroEHR | EHRbase too |
| --- | --- | --- | --- |
| Saving in the FLAT format | `?format=FLAT&templateId=…` | media type `application/openehr.wt.flat+json` and header `openehr-template-id` | no, needs both ways |
| `ctx/template_id` in FLAT | sent | refused as unknown | yes, may be left out |
| Version in the `ETag` header | expects `"…"` | sends the weak form `W/"…"` | sends `"…"`; reading both is enough |
| Stored queries | JSON | `text/plain` only | yes |
| Paths in the WebTemplate | `[archetype and name/value='name']` | short form `[archetype,'name']` | reading both is enough |
| Time of a single event in the WebTemplate | expects a `time` node | leaves it out | – |
| `inContext` in the WebTemplate | expected | missing | – |
| Template version in the list | absent | `"1"`, which onEHR compares with the version in the package | – |
| Description in a contribution | without `_type` | needs `_type` | yes |
| Folders | empty lists, no `archetype_details` | refuses both | not tried |
| `CLUSTER.items` in the templates onEHR generates | optional | refused, the reference model makes it mandatory | yes |

Two older test templates also describe single attributes as lists. FerroEHR refuses them, EHRbase does not.

## What still fails behind the translation

- **A repeated save can create a second document.** onEHR chooses the id of a new document so that it can find it again when the
  answer got lost. FerroEHR assigns an id of its own. onEHR then finds nothing and saves again. A save of several sections is
  protected, because FerroEHR keeps the id of the contribution and refuses the second one with 409.
- **Intervals of counts and of dates are stored empty.** onEHR does not support these types. EHRbase refuses what onEHR sends;
  FerroEHR accepts it and stores an interval without limits.
- **A code on a plain text field** (`|code` on `DV_TEXT`) is refused in the FLAT format. EHRbase turns it into a coded text.
- **One check failed because FerroEHR could do more:** it stored intervals of quantities without limits in the template also for a
  section saved on its own. onEHR now saves such a section as a contribution, which EHRbase accepts too. FerroEHR was not measured
  again since.
- The remaining failures concern times and required fields when a document is changed, one value of repeated measurements, and folders.
  Their causes have not been examined.
