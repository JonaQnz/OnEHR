# openEHR data types

Which data types of the openEHR Reference Model a form can enter, store and open again. The table is measured, not
derived from the code: for every type, [a test](../tests/integration/rm-types.test.js) uploads a template, generates a form
from it, enters a value, saves it and compares the document that EHRbase returns. It does so for both ways of saving, a
section on its own and a form as one contribution. The last run is in the [test results](testing/results.md).

| Data type | Field in the form | Support |
| --- | --- | --- |
| `DV_TEXT` | Text, short or long | ✅ Full |
| `DV_CODED_TEXT` | List or code search | ✅ Full |
| `DV_ORDINAL` | List | ✅ Full |
| `DV_QUANTITY` | Number with unit | ✅ Full |
| `DV_COUNT` | Number | ✅ Full |
| `DV_PROPORTION` | Percentage or numerator and denominator | ✅ Full |
| `DV_BOOLEAN` | Yes / no | ✅ Full |
| `DV_DATE` | Date | ✅ Full, complete dates only |
| `DV_DATE_TIME` | Date and time | ✅ Full |
| `DV_TIME` | Time | ✅ Full |
| `DV_DURATION` | Duration | ✅ Full |
| `DV_IDENTIFIER` | Number with issuer, assigner and type | ✅ Full |
| `DV_URI` | Address | ✅ Full |
| `DV_EHR_URI` | Text | ✅ Full |
| `DV_PARSABLE` | Text | ✅ Full, always stored with the formalism `text/plain` |
| `DV_INTERVAL<DV_QUANTITY>` | From and to, with unit | ✅ Full |
| `DV_INTERVAL<DV_QUANTITY> without limits in the template` | From and to, with unit | 🟡 Partial |
| `DV_INTERVAL<DV_COUNT>` | – | ❌ None |
| `DV_INTERVAL<DV_DATE_TIME>` | – | ❌ None |
| `DV_SCALE` | – | ❌ None |
| `DV_MULTIMEDIA` | – | ❌ None |

- **Full:** entered, stored and opened again without a difference, on its own and in a contribution.
- **Partial:** the template names the interval but not its limits. It is stored in a contribution, but the form shows
  nothing when the document is opened again, and EHRbase refuses the section when it is saved on its own.
- **None:** the designer offers a plain text field instead. EHRbase refuses the document when such a field is filled in, so
  nothing wrong is stored. Leave the field out of the form.

`DV_PARAGRAPH`, `DV_STATE`, `DV_PERIODIC_TIME_SPECIFICATION`, `DV_GENERAL_TIME_SPECIFICATION` and the remaining intervals
have no field of their own and are not measured.

## Constraints from the template

| Constraint | Checked in the form |
| --- | --- |
| Units, range and precision of a quantity | Yes, per unit |
| Range of a count | Yes |
| Kind of a proportion | Yes |
| Codes of a local code list, values of an ordinal | Yes |
| Codes of an external terminology | Yes, through the connected terminology server |
| Occurrences of fields and groups | Yes |
| Pattern or list of allowed texts for `DV_TEXT` | No, EHRbase decides when saving |
| Partial dates such as "March 2026" | No, a date is always complete |
| `null_flavour` for a missing value | No, the field stays empty and the element is left out |

The history of this work and the reasons behind single decisions are in the
[conformance notes](features/rm-type-spec-conformance.md).
