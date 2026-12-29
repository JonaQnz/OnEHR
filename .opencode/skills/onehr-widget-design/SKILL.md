---
name: onehr-widget-design
description: Build non-destructive widgets from existing supported stored-query definitions.
---

Inventory list_data_widgets, list_widget_packages and list_aql_functions. Inspect only available metadata; never run clinical queries. Match widget intent to an existing query, field types and expected series/units. If none fits, create one with create_aql_function in packageName ai-test (rules in your system prompt); if the data is not in any template, report a gap. Create only a new draft/test widget using its actual MCP schema; verify it by listing again. Add it to your own composition with add_to_composition, block {"type":"widget","widgetId":"<id>"}. Avoid showing real patient data; describe intended preview if synthetic data is unavailable.
