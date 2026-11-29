# OpenEgiz app translations

Catalogs: `en-US`, `ru-RU`, `kk-KZ`, one `openegiz-app.json` each. How the locale is chosen is described in
[ADR 0008](../../../../docs/adr/0008-plugin-locale-override.md).

## Adding or changing a string

1. In the source, write `t('area.leaf-name', 'English default')` using `t` from `@grafana/i18n`.
2. Run `npm run i18n:extract`. It rewrites `en-US` from the source; never edit that file by hand.
3. Add the same key to `ru-RU` and `kk-KZ`.
4. Run `npm run i18n:check`.

Code rules:

- Call `t()` at render time (inside a component or function), never at module scope. Turn constant labels into functions.
- When a call interpolates values, pass `interpolation: { escapeValue: false }`. React already escapes the text; without
  the option i18next escapes it again and `devices/a/b` shows up as `devices&#x2F;a&#x2F;b`.
- Do not name a placeholder `count`: i18next treats it as a plural selector.
- Never assemble a sentence from translated fragments or insert a noun such as "Twin" through a placeholder. Russian
  and Kazakh need different endings, so give each variant its own key.
- Keys are lowercase, dot-separated, with kebab-case leaves. Areas: `app`, `common`, `twins`, `types`, `things`
  (UI shared by Twins and Twin Types), `connections`, `policies`, `config`. Reuse a `common.*` key for identical words.
- The extractor reads plain string defaults. `<Trans>` with nested markup does not fit it; use `t()`.

Not translated: identifiers, Twin and Policy IDs, JSON keys, Ditto and API field names, values such as `open`, snippet
and mapper code, example IDs, product and protocol names (MQTT, HTTP, SSE, SSL, QoS, CLI).

## Writing style

- Natural, concise UI language for a plant operator in Kazakhstan. Do not translate word for word.
- Buttons use verbs: «Сохранить» / «Сақтау». Russian uses the infinitive; Kazakh uses the verbal noun.
  Instructions in sentences use the polite imperative («Введите…», «…енгізіңіз»).
- Sentence case.
- Keep `{{placeholders}}` unchanged. In Kazakh, do not attach a suffix to a placeholder; rephrase so the suffix goes on
  a noun («{{id}} қосылымы ашылды»).
- Keep button, tab, badge and field labels short.
- Kazakh uses Cyrillic with the Kazakh letters ә, ғ, қ, ң, ө, ұ, ү, һ, і, vowel harmony in suffixes and established IT
  vocabulary.

## Terminology

| English | Russian | Kazakh |
| --- | --- | --- |
| Twin / Twins | двойник / двойники | егіз / егіздер |
| Twin Type | тип двойника | егіз түрі |
| Telemetry | телеметрия | телеметрия |
| Policy | политика доступа (short: политика) | қатынау саясаты (short: саясат) |
| Connection | подключение | қосылым |
| 3D Scene | 3D-сцена | 3D сахна |
| feature / features | характеристика / характеристики | сипаттама / сипаттамалар |
| feature property | свойство | қасиет |
| attribute | атрибут | атрибут |
| description | описание | түсіндірме (not «сипаттама», which means feature) |
| Live (status) | Онлайн | Онлайн |
| Polling (status) | Опрос | Сұрау |
| Offline (status) | Нет связи | Байланыс жоқ |
| Connect a device | Подключить устройство | Құрылғыны қосу |
| Twin ID | ID двойника | Егіз ID |
| namespace | пространство имён | атаулар кеңістігі |
| parent / child | родитель / дочерний | аталық / еншілес |
| payload mapping / mapper | преобразование сообщений / преобразователь | хабарламаларды түрлендіру / түрлендіргіш |
| settings | настройки | баптаулар |
| search / delete / edit | поиск / удалить / изменить | іздеу / жою / өңдеу |
