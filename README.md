# SystemAtlas

**Live demo:** https://system-atlas.erviclabs.com · Part of [Ervic Labs](https://erviclabs.com)

Draw a cloud architecture, send live traffic through it, then break it and watch what fails next. An [Ervic Labs](https://erviclabs.com) app.

Everything runs in the browser. There is no backend, account, API key or upload.

## Run it

```sh
npm install
npm run dev        # http://localhost:5173
npm test           # simulation math and file validation
npm run build      # typecheck and build to dist/
npm run test:e2e   # Playwright at 1280×800 and 390×844, against the built app
```

The browser tests need `npm run build` first and `npx playwright install chromium` once. To use a Chromium you already have, set `PW_CHROMIUM=/path/to/chrome`. The preview server sends the headers in `public/_headers`, so the tests run under the production CSP.

## Deploy

Cloudflare Pages, build command `npm run build`, output directory `dist`, Node 22 or later. No environment variables or bindings. Target: https://system-atlas.erviclabs.com

## How the simulator works

`src/sim` is a seeded discrete-event simulator with no UI dependencies. Every request is an event chain, and nothing about a cascade is scripted. Failures spread because of these rules:

- **Slots.** Each node has a fixed concurrency and a bounded queue. A slot stays busy while its request waits on a downstream call, so a slow dependency uses up its callers. A full queue rejects.
- **Timeouts and retries.** Callers give up after their timeout and retry with jittered exponential backoff. The callee isn't told and finishes the abandoned work anyway.
- **Circuit breakers.** One per connection. Opens when half of the last 100 calls fail (30 minimum), waits 5 s, then closes after 5 successful probes.
- **Caches** refill only on successful origin reads, so a cache can't warm up while its database is down.
- **Queues** feed competing consumers as they free up. Failed messages are redelivered with backoff, then sent to the dead-letter queue.
- **Routing.** Clients, CDNs and gateways pick one target by weight and avoid open breakers. Workers and services call every dependency: cache, database read, database write, services, then queues.

The tests hold simulated queues to closed-form M/M/1 and M/M/c (Erlang C) results.

### Faults

| Fault | What it does |
| --- | --- |
| 10× Traffic Spike | Multiplies a client's rate by 10. On any other node, adds direct traffic worth 9× what it was receiving. |
| Kill Primary DB / Kill Node | Refuses new work and drops everything in progress. Queues keep their messages. |
| Flush Cache / Cold Start | Empties a cache. Other nodes start cold, up to 6× slower, and warm up with traffic. |
| Inject 400 ms Latency | Adds 400 ms to calls entering the node's region, or the node itself if it has no region. |

A fault applies to the selected node, or to the usual suspect when nothing suitable is selected.

### Limits worth knowing

- It is a teaching and reasoning tool, not a capacity planner. Default service times and limits are plausible round numbers, not measurements of any vendor's product.
- Latency percentiles cover successful requests over a rolling 3 seconds. Failures show up in the error rate.
- Moving packets are a sample, slowed down so they can be seen. The metrics count every request.
- There is no autoscaling, primary failover, replication lag or connection pooling model.
- If a device can't keep up in real time, the simulated clock slows down and turns orange. Results stay correct.

## Files

A diagram exports as versioned JSON and is validated on import. SVG and PNG exports embed the fonts and show the current state.
