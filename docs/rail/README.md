# Rail: wagon digital twins on OpenEgiz

Рабочий контур проекта «Цифровой двойник железнодорожного вагона КТЖ». Всё, что не относится к платформе, живёт в новых путях; правки upstream-файлов — отдельными коммитами `rail:` (ADR-0013).

## Решения

| ADR | Тема |
|---|---|
| [0011](../adr/0011-rail-observations-vs-twin-state.md) | Наблюдения — append-only в rail-хранилище; Ditto получает только проекцию состояния |
| [0012](../adr/0012-rail-ui-inside-grafana.md) | Операторский UI — панель `rail-map` и страницы в `openegiz-app`; записи через Identity Proxy |
| [0013](../adr/0013-rail-fork-and-upstream-policy.md) | Форк, ветки `rail/*`, минимальный дрейф от upstream |
| [0014](../adr/0014-rail-postgis-store.md) | Отдельный PostGIS для топологии, наблюдений и покрытия |
| [0015](../adr/0015-rail-twin-naming-and-access.md) | `org.openegiz.rail:*`, контрольная цифра номера, группы и политики |

## Контракты

- `contracts/rail/observation-1.0.schema.json` — каноническое наблюдение.
- `contracts/rail/wagon-twin-1.0.schema.json` — проекция в Ditto.
- `contracts/rail/asyncapi.yaml` — MQTT-топики.
- `contracts/rail/openapi.yaml` — `rail-api`.

Любое изменение контракта — RFC у архитектора до кода.

## Зоны ответственности

| Зона | Путь | Владелец |
|---|---|---|
| Контракты, ADR | `contracts/`, `docs/adr/00*rail*` | orchestrator |
| Инфраструктура, overlay-чарты, CI | `deploy/rail/`, `charts/rail/` | platform |
| Топология, пикетаж, тайлы, покрытие | `services/rail-geo/` | geo |
| Симулятор | `examples/rail/` | sim |
| Проекция в Ditto, SDK | `sdk/python/openegiz/rail.py`, `services/rail-core/projection/` | integration |
| Идентификация, фьюжн, позиционирование | `services/rail-core/` | twins |
| Команды и записи | `services/rail-api/` | twins |
| Карта | `plugins/rail-map/` | map |
| Страницы оператора, i18n | `plugins/grafana-app/src/` | ops-ui |
| Компьютерное зрение | `services/rail-cv/` | cv |
| Физический отпечаток | `services/rail-fingerprint/` | research |

Правила параллельной работы: один каталог — один владелец; PR обязан проходить контрактные тесты и e2e-сценарий на симуляторе; изменения в файлах, существующих в upstream, — отдельным коммитом с префиксом `rail:`.

## Локальный стенд

Требуется WSL2 с Docker Desktop и минимум 6 GiB памяти под Docker.

```bash
git -c core.autocrlf=false clone https://github.com/erkevibe/openegiz.git
cd openegiz
make up          # Dev Profile, креды генерируются в deploy/compose/.env
make smoke
make example-mine
```

Слой rail поднимается теми же Make-целями, что и платформа, но с оверлеем:

```bash
# в deploy/compose/.env должны быть RAIL_DB_PASSWORD, RAIL_READER_PASSWORD,
# RAIL_INGEST_PASSWORD, RAIL_API_PASSWORD, RAIL_CORE_PASSWORD
# (RAIL_DB_PORT=5434, RAIL_SEED=1)
make rail-up      # платформа + PostGIS, rail-core, политика и дашборд
make rail-smoke   # симулятор -> приём -> PostGIS -> Ditto
make rail-down
```

Важно: сервисы rail принадлежат тому же Compose-проекту, поэтому `make up` или `make smoke` без оверлея считают их сиротами и удаляют. После них нужен повторный `make rail-up`; именно поэтому добавлены отдельные цели.

Оверлей добавляет PostGIS, одноразовую миграцию схемы, политику `rail:basic_policy`, сервис `rail-core`, read-only datasource `openegiz-rail` и дашборд `rail-overview`. Datasource и дашборд создаются через API Grafana, потому что её каталог provisioning смонтирован только на чтение. TimescaleDB платформы не трогается.

Особенности этой машины: `5432` занят локальным PostgreSQL, поэтому `TIMESCALEDB_PORT=5433`; в WSL нужен `DOCKER_CONFIG` на конфиг без `credsStore` (иначе `docker-credential-desktop.exe: exec format error`), а `make` ставится без sudo через `apt-get download make` + `dpkg -x`.

## Вехи

- **M0** — спайки, ADR, контракты, форк, стенд.
- **M1** — двойник на симуляторе, видимый на карте Grafana.
- **M2** — реальные источники на пилотной станции, CV + RFID + весы.
- **M3** — карта сети РК и анализ покрытия.
- **M4** — полевые испытания и оптимизация расстановки датчиков.
- **M5** — физическая идентификация вагона как плагин identity-resolution.

## Известные ограничения M0

- Анонимные наблюдения сохраняются, но не попадают в окно вагона: разрешение по исключению появится вместе с позиционным слоем, который привяжет их к физически возможным кандидатам.
- Троттлинг публикации и номер версии проекции живут в памяти процесса. После рестарта возможна одна лишняя публикация, а версия начнётся с 1.
- `projection_version` в атрибутах двойника выставляется при создании документа; последующие обновления идут потоком фич и его не меняют. Авторитетный счётчик изменений — `_revision` самого Ditto, он и растёт при каждой публикации.
- Конфликт двух источников, называющих разные номера, виден только после сшивки кандидатов: пока каждый номер идёт в своё окно.

## Термины

`наблюдение` — единичное свидетельство присутствия; `проекция` — производное состояние в Twin; `пикетаж` — линейная привязка вдоль пути; `слепая зона` — участок без наблюдений за горизонт; `отпечаток` — вектор физических характеристик вагона.
