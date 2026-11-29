# Storage engine benchmark (issue #74): TimescaleDB vs InfluxDB 3 Core at 512 MiB

Evidence for [ADR-0009](adr/0009-normalized-telemetry-on-timescaledb.md). The benchmark scripts were throwaway and are not in the repository; the commands below are enough to reproduce the runs.

Run on 2026-11-29 (about 21:30–21:55 +05). Host: linux/arm64, 20 CPUs, 119 GiB RAM, 15 GiB swap, Docker 29.6.2, cgroup v2, overlay2. The host was shared with other agents. Containers were not CPU-limited. The engines ran one at a time. Each configuration was loaded once.


## Comparison (task configuration: `--memory 512m`)

With `--memory 512m` alone, Docker set MemorySwap to 1 GiB, so each container could also use 512 MiB of swap. TimescaleDB used no swap. InfluxDB did.

| Metric | A: TimescaleDB 2.32.1-pg17 | B: InfluxDB 3 Core 3.12.3 (default flags) |
|---|---|---|
| Idle MiB (30 s) | 37.2 | 31.8 |
| Peak load MiB (usage) | 173.3 (`docker stats` 172.9); swap 0 | 512.3 (`docker stats` 511.9, at the cap); swap peak seen during load 151.6 |
| Post-query MiB | 165.2; swap 0 | 502.2, plus 152 swap (lifetime swap peak 249) |
| Load wall time | 16.56 s (COPY) | 215.93 s (client-paced, see Method) |
| Rows after load | 4,320,000 | 4,320,000 |
| Disk (`du -sh` of volume) | 1.9G (pg_wal 1.0G, base 909.3M) | 343.1M (WAL 316.4M, dbs 26.5M, 139 Parquet files) |
| Q1 median ms (10 rows) | 0.44 | 43.1 |
| Q2 median ms (360 rows) | 0.69 | 12.0 |
| Q3 median ms (14,450 rows) | 409.3 | 35.7 |
| Q4 median ms (500 rows) | 5.3 | **failed 5/5, HTTP 429** (rewrite Q4b: 44.8; Q4c: 46.3) |
| Q5 median ms (8,640 rows) | 4.0 | 29.1 |
| OOM-killed / restarts | no / 0 (`oom_kill 0`) | no / 0 in this configuration. **Yes with swap disabled** (below) |
| Rows after `docker restart` | 4,320,000 | 4,320,000 (healthy after 1.4 s) |
| linux/amd64 + linux/arm64 | yes + yes | yes + yes (listed as `linux/arm64/v8`) |
| `image inspect .Size` (arm64) | 1,741,540,937 B | 456,577,103 B |

`usage` is `memory.current - inactive_file`, the figure `docker stats` reports. It includes some active page cache. TimescaleDB's `memory.current` and `memory.peak` reached 512 MiB through page cache (`memory.events max` > 0, `oom 0`). Its peak anonymous memory during load was 12.9 MiB, which does not include shared_buffers (shared memory). InfluxDB's peak anonymous memory during load was 503.0 MiB.

Idle after a restart with data loaded: TimescaleDB 92.1 MiB, InfluxDB 133.6 MiB.

Other InfluxDB Q medians after the restart (default run, `if_queries_after_restart.json`): Q1 37.1, Q2 16.1, Q3 40.3, Q4 failed 5/5, Q5 30.3.

### Result sanity
- Q1, Q2, Q3 and Q5 returned the same row counts on both engines. The compared last rows match, including the Q3 average `2.342667857142857`.
- Q4b and Q4c returned 500 rows. Their first and last rows match TimescaleDB's Q4 values.
- TimescaleDB: `count(value_num)=3,456,000`, `count(value_str)=864,000`, 50 Twins, 10 features. InfluxDB's count query returned the same.

## InfluxDB 3 Core with swap disabled (`--memory 512m --memory-swap 512m`)

| Config | Data | Load result | Queries | Restart |
|---|---|---|---|---|
| default flags | 24 h, 4.32 M | **OOM-killed** (exit 137) after 3,560,000 acked rows, 179.0 s | n/a | one `docker start` tried: OOM-killed again |
| `--force-snapshot-mem-size 20%` | 24 h | **OOM-killed** after 2,980,000 acked rows, 149.1 s | n/a | 1st start OOM-killed; 2nd healthy with 2,980,000 rows |
| `--wal-files-per-snapshot 30` | 24 h | all 4.32 M acked, 215.99 s, peak 429.1 MiB, no OOM | **unstable** (below) | `docker restart` of the OOM-killed container: healthy in 1.1 s, 4,320,000 rows |
| default flags | latest 12 h, 2.16 M | loaded, 107.8 s, peak 332.3 MiB | count OK; **OOM-killed on the 2nd Q1 run** | one `docker start` tried: OOM-killed during startup |
| default flags | latest 6 h, 1.08 M | loaded, 53.7 s; 204.8 MiB after load (not a sampled peak) | **all passed**, including the original Q4; usage reached 511.3 MiB | 1,080,000 rows, 309.7 MiB |

TimescaleDB was not rerun with swap disabled. Its main run used 0 swap (`memory.swap.peak = 0`).

`--wal-files-per-snapshot 30`, queries:
- First pass, 20 s after load: the full count with two `count(DISTINCT ...)` returned 200 (73 ms). The next request (Q1) and all later ones got `ConnectionResetError(104, 'Connection reset by peer')`; the container was `exit=137 OOMKilled=true`. This pass does not show which of the two requests caused the kill.
- Second pass, one query at a time with a `docker start` after each kill:

| Query | Outcome |
|---|---|
| Q1 | 4 runs OK, OOM-killed on the 5th |
| Q2 | 5/5 OK, median 14.2 ms |
| Q3 | OOM-killed on the 1st run |
| Q5 | 1 run OK, OOM-killed on the 2nd |
| Q4b | OOM-killed on the 1st run |
| Q4 | OOM-killed on the 1st run |

6 h medians (ms): Q1 71.1, Q2 13.6, Q3 72.1 (3,650 rows), Q4 90.5, Q4b 90.5, Q4c 72.5, Q5 78.3 (2,160 rows). Q3 and Q5 cover only 6 h of data here.

## Verbatim failures

InfluxDB Q4 (window function), HTTP 429, 5/5 with the default run, and 5/5 again after restart:
```
Resources exhausted: Memory Exhausted while SpillPool (DiskManager is disabled)
```
Server log:
```
2026-11-29T16:36:49.002821Z ERROR influxdb3_server::http: Error while handling request error=datafusion error: Resources exhausted: Memory Exhausted while SpillPool (DiskManager is disabled) method=GET path=/api/v3/query_sql content_length=None database=bench client_ip=<docker-bridge-gateway>
```
Swapless, default flags:
```
FAILURE batch 179: RemoteDisconnected('Remote end closed connection without response')
LOAD_SECONDS=179.00 ROWS_ACKED=3560000 BATCH=20000
status=exited exit=137 OOMKilled=true restarts=0
```
Swapless, `--force-snapshot-mem-size 20%`:
```
FAILURE batch 150: RemoteDisconnected('Remote end closed connection without response')
LOAD_SECONDS=149.06 ROWS_ACKED=2980000 BATCH=20000
```
Default run, forced snapshot (not an error):
```
2026-11-29T16:36:04.415449Z  WARN influxdb3_write::write_buffer: forcing snapshot as buffer size > mem threshold current_buffer_size_bytes=279996046 memory_threshold_bytes=268435456
```

`restarts=0` everywhere because no restart policy was set. A deployment with `restart: unless-stopped` would restart an OOM-killed container; this run did not test that behaviour.

**File limit:** no query file-limit error occurred (24 h of data, 139 Parquet files in the default run, 117 files in the tuned run after load). The saved server logs contain no "file limit" message. Ranges long enough to reach the limit were not tested.

**Previous attempt:** `old/influx_attempts.log` records three OOM kills with `no_sync=true`. This run did not reproduce them. It used synced writes only.

TimescaleDB: no errors in the load or in any query.

## InfluxDB `serve` flags (from `influxdb3 serve --help-all` in the image)

Full text is in `influx_serve_help_all.txt`.

| Area | Flag | Help text summary / default |
|---|---|---|
| Query file limit | `--query-file-limit <LIMIT>` | "Max parquet files allowed in a query". No default is printed. |
| Query fan-out | `--datafusion-max-parquet-fanout <N>` | default 1000 |
| Generations | `--gen1-duration` | default 10m |
| | `--gen1-lookback-duration` | startup look-back for the gen1 file index; no default printed |
| Compaction | none | `--help-all` lists no compaction flag. Its only match for "compact" is in the `--wal-files-per-snapshot` help ("keep the query path and compactor more current") |
| Retention | `--retention-check-interval` | default 30m |
| | `--delete-grace-period` | default 24h (hard-deleted databases and tables) |
| WAL / snapshot | `--wal-flush-interval` | default 1s |
| | `--wal-files-per-snapshot` | default 600 |
| | `--snapshotted-wal-files-to-keep` | default 300 |
| | `--snapshot-concurrency-limit` | default: number of CPUs |
| | `--wal-replay-concurrency-limit` | default max(num_cpus, 10); help warns a high value can lead to OOM |
| | `--checkpoint-interval` | default disabled |
| Memory | `--exec-mem-pool-size` | default 20% |
| | `--force-snapshot-mem-size` | default 50% |
| | `--force-snapshot-max-age` | default 1h |
| Caches | `--file-cache-size` (default 20%), `--file-cache-recency` (5h), `--disable-file-cache` | |
| | `--parquet-mem-cache-prune-percentage` (0.1), `--parquet-mem-cache-prune-interval` (1s) | |
| | `--table-index-cache-max-entries` (100), `--table-index-cache-concurrency-limit` (20) | |
| | `--last-cache-eviction-interval` (10s), `--distinct-cache-eviction-interval` (10s) | |

Not tested: `--exec-mem-pool-size`, `--file-cache-size`, `--disable-file-cache`, `--snapshot-concurrency-limit`, `--num-datafusion-threads`, and combinations of tuning flags. A better swapless configuration may exist. The host has 20 CPUs, and some defaults scale with CPU count.

## Extra: TimescaleDB columnstore (not part of the requested comparison)

After the main measurements, the single chunk was compressed with `segmentby='thing_id,feature'` and `orderby='time DESC'`. This took 8.87 s of wall time.
- Hypertable size: 875 MB → 29 MB. Database size: 884 MB → 39 MB.
- Volume `du`: 1.9G → 1.0G. The remainder is consistent with pg_wal, measured at 1.0G before compression; it was not re-split afterwards.
- Medians (ms): Q1 0.63, Q2 0.64, Q3 56.0, Q4 10.4, Q5 1.9.

## Method and limits

- **Data:** `gen_data.py 24 data24h` produced 4,320,000 rows, `2026-11-28T16:29:40Z` to `2026-11-29T16:29:30Z`, in matching CSV and line protocol. 8 numeric and 2 string features. The generator now uses `crc32` instead of the randomized `hash()`; values still depend on seed 74 and the time anchor.
- **Timescale schema:** `schema.sql`. Default `create_hypertable` with 7-day chunks, which also creates `telemetry_time_idx`, plus `(thing_id, feature, time DESC)`. All rows landed in one chunk. This is the 7-column benchmark shape. The repo's product schema (`value_bool`, CHECK constraint, parent index, `telemetry_latest` trigger, roles) was **not** benchmarked, so load time and disk exclude those costs.
- **Tuned settings seen:** shared_buffers 163848 kB, work_mem 8 MB, maintenance_work_mem 64 MB, max_wal_size 1024 MB, max_connections 25.
- **Timescale load:** `load_timescale.py` streams CSV into one `\copy` through `docker exec`, so the psql client runs inside the measured cgroup. `ANALYZE` ran afterwards and is not in the load time.
- **InfluxDB load:** `load_influx2.py`, one sequential writer, 20,000 lines per request, `no_sync=false`. It stops at the first failure. Throughput was a steady ~20k rows per second (about one request per 1 s, matching the 1 s WAL flush interval). So **215.93 s is not InfluxDB's maximum ingest rate**. Larger or concurrent batches were not tested, and they would change memory pressure.
- **Time windows:** both engines use the fixed end `2026-11-29T16:29:30Z` rather than `now()`. Q3 returns one series per Twin (grouped by bucket and `thing_id`).
- **Query timing (not identical paths):** Timescale uses psql `\timing`, 5 runs in one session inside the container (Unix socket, text rows, output discarded, `docker exec` overhead excluded). InfluxDB uses HTTP from the host through the published port, timing the full JSON body, with a new connection per request. Treat differences of a few ms with caution. Medians include the first run. Timescale first runs were: Q1 7.4, Q2 8.3, Q4 16.6, Q5 183.2 ms. No OS page cache drop was done.
- **Memory sampling:** `memwatch2.py` polls cgroup files about every 0.2 s and also samples `docker stats` (9 samples for the short Timescale load, 108 for InfluxDB). Spikes between samples can be missed. In `if_mem_restart_default.json` the peak also covers the pre-restart container, so it is not used.
- **Disk:** measured after load (Timescale after `CHECKPOINT`; InfluxDB after the queries, before restart). WAL retention and recycling settings dominate both totals at this data size, so these totals do not extrapolate linearly.

Q4 SQL variants (InfluxDB):
- **Q4:** `row_number() OVER (PARTITION BY thing_id, feature ORDER BY time DESC)`, then `rn=1`.
- **Q4b:** `SELECT thing_id, feature, max(time), last_value(value_num ORDER BY time), last_value(value_str ORDER BY time) ... GROUP BY thing_id, feature`.
- **Q4c:** the same with `selector_last(value_num, time)['value']`.

Exact SQL is in `queries_ts.py`, `queries_if.py` and the `*_queries*.json` files.

## Exact commands

```bash
python3 gen_data.py 24 data24h

# A
docker run -d --name bench74-timescale --memory 512m -p 127.0.0.1:15474:5432 \
  -e POSTGRES_PASSWORD=benchpw -e POSTGRES_DB=bench -e TS_TUNE_MEMORY=512MB -e TS_TUNE_NUM_CPUS=2 \
  -e TIMESCALEDB_TELEMETRY=off -v bench74-timescale-vol:/var/lib/postgresql/data timescale/timescaledb:2.32.1-pg17
docker exec -i bench74-timescale psql -U postgres -d bench -v ON_ERROR_STOP=1 < schema.sql
bash snap.sh bench74-timescale                      # idle after 30 s; also used after load/queries
python3 memwatch2.py bench74-timescale ts_mem_load.json &   # SIGTERM after load
python3 load_timescale.py bench74-timescale data24h.csv
python3 queries_ts.py ts_queries.json
docker exec bench74-timescale psql -U postgres -d bench -Atc CHECKPOINT
docker run --rm -v bench74-timescale-vol:/d alpine du -sh /d
docker restart bench74-timescale                    # then SELECT count(*)

# B  (influx_up.sh [extra serve flags]; influx_up_noswap.sh adds --memory-swap 512m)
docker run -d --name bench74-influxdb --memory 512m -p 127.0.0.1:18174:8181 \
  -v bench74-influx-vol:/var/lib/influxdb3 influxdb:3.12.3-core \
  influxdb3 serve --node-id bench --object-store file --data-dir /var/lib/influxdb3 --without-auth
curl -X POST http://127.0.0.1:18174/api/v3/configure/database -H 'Content-Type: application/json' -d '{"db":"bench"}'
python3 memwatch2.py bench74-influxdb if_mem_load_default.json &
python3 -u load_influx2.py 20000                    # [batch] [max_lines] [skip_lines]
#   12 h: load_influx2.py 20000 2160000 2160000     6 h: load_influx2.py 20000 1080000 3240000
python3 queries_if.py if_queries_default.json       # [out] [comma-separated query keys]
docker run --rm -v bench74-influx-vol:/d alpine du -sh /d
docker restart bench74-influxdb

# images
docker buildx imagetools inspect docker.io/timescale/timescaledb:2.32.1-pg17
docker buildx imagetools inspect docker.io/library/influxdb:3.12.3-core
docker image inspect --format '{{.Size}}' <image>
```

Index digests: TimescaleDB `sha256:2f5e6969faa5cd7f4b075d65f124e30dc50d456b7b807e5c1acd9d51ba7df51c`; InfluxDB `sha256:9eb55d1873ea629e497179cc465d1d345a78f4bce5c5bc318d3d3ac0b8647022`.

Cleanup: both `bench74-` containers and both volumes were removed. A final listing showed no `bench74-` containers or volumes. The `alpine:latest` image was pulled for `du` and left in place. No repository files were edited.
