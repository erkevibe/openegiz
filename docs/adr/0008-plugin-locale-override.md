---
status: accepted
---

# Plugin-scoped language override for Kazakh

The OpenEgiz Grafana plugins are localized in English, Russian, and Kazakh through Grafana's plugin i18n (`@grafana/i18n`, catalogs in `src/locales/<locale>/<plugin-id>.json`). By default the plugins follow the Grafana user's language. Grafana 12 offers Russian but no Kazakh, so the app header also offers a plugin-scoped override (Auto / English / Русский / Қазақша), kept per browser in `localStorage` (`openegiz.locale`) and honored by the app and the glTF 3D Scene panel.

The plugins register the chosen catalog under Grafana's active language for their own i18n namespace only. Grafana's own interface keeps the user's Grafana language; untranslated keys fall back to the English default in the source.

## Considered Options

- **Grafana user language only**: Rejected. Kazakh-speaking operators could never get Kazakh.
- **Change Grafana's whole i18n language from the plugin**: Rejected. Grafana does not accept unknown language codes, and the plugin would silently change the language of every other page.
- **Store the override in Grafana user preferences**: Rejected. Grafana validates the language field against its own list, and a separate per-user settings store would need a backend for a preference that fits a browser.

## Consequences

- The override applies per browser, not per Grafana user, and switching reloads the page.
- `make lint` runs `npm run i18n:check`: every key in source must exist in all three catalogs, with matching placeholders.
- When Grafana adds Kazakh, "Auto" picks it up with no change to the catalogs.
