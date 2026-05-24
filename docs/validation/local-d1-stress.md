# Local D1 Stress Run

Run: 2026-05-24T06:00:12.516Z

Command:

```bash
bun run scripts/live-stress.ts --write-batches 100 --batch-size 10 --read-iterations 400 --markdown docs/validation/local-d1-stress.md
```

Environment:

- Bun 1.3.3
- Wrangler 4.94.0
- Temporary fixture project removed after the run unless `--keep-temp` was used

Fixture:

- Writer: 100 batches with 10 inserts per batch
- Reader: 400 aggregate reads
- Binding: `DB`

## Results

| Path | Writer operations | Writer failures | Reader operations | Reader failures | Final rows | Duration |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| direct-multi-owner | 920 | 80 | 387 | 13 | 920 | 5.87s |
| proxy-owned | 1000 | 0 | 400 | 0 | 1000 | 2.88s |

## Failure Samples

Only the first line of each captured error is shown.

- direct-multi-owner direct-writer: D1_ERROR: NOSENTRY database is locked: SQLITE_BUSY
- direct-multi-owner direct-writer: D1_ERROR: NOSENTRY database is locked: SQLITE_BUSY
- direct-multi-owner direct-writer: D1_ERROR: NOSENTRY database is locked: SQLITE_BUSY
- direct-multi-owner direct-writer: D1_ERROR: NOSENTRY database is locked: SQLITE_BUSY (extended: SQLITE_BUSY_SNAPSHOT)
- direct-multi-owner direct-writer: D1_ERROR: NOSENTRY database is locked: SQLITE_BUSY (extended: SQLITE_BUSY_SNAPSHOT)
- direct-multi-owner direct-reader: D1_ERROR: Failed to parse body as JSON, got: Error: internal error; reference = j8r55q2nnvjldbkd7thpj9o2
- direct-multi-owner direct-reader: D1_ERROR: Failed to parse body as JSON, got: Error: internal error; reference = qriep4eulago5fjq7rdkmoub
- direct-multi-owner direct-reader: D1_ERROR: Failed to parse body as JSON, got: Error: internal error; reference = sf6p13q4gqhhcbatbm0g02ac
- direct-multi-owner direct-reader: D1_ERROR: Failed to parse body as JSON, got: Error: internal error; reference = iuj4imucmqaunbjnmp717m6a
- direct-multi-owner direct-reader: D1_ERROR: Failed to parse body as JSON, got: Error: internal error; reference = 74es2it3bs2aq1ggvvj6oj48

## Notes

On this run, the direct control reported 80 writer failures and 13 reader failures; 920 rows survived.  The proxy run reported no reader or writer failures and finished with 1000 rows, matching the 1000 successful inserts.

The useful comparison here is ownership, not throughput.  The first run starts separate Wrangler/Miniflare D1 owners for the reader and writer.  The second run keeps one local D1 owner alive behind the proxy and sends both processes over HTTP.
