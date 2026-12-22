# Contributing

Needs Node.js 22.18 or later. TypeScript runs directly, without a build step, except in the packaged app.

```bash
npm install
npm run check    # types
npm test         # every test, in parallel; the rendering test needs Chrome or Edge
npm start        # the desktop app from source
```

| Folder | What it holds |
|---|---|
| `core/` | The crawler and its rules. No dependencies and no Node.js APIs: requests come in through a fetcher |
| `node/` | What needs Node.js: requests, TLS, DNS, headless browser, storage, tools, MCP and the local server |
| `ui/` | The interface: plain HTML, CSS and JavaScript |
| `desktop/` | The Electron window around it |
| `test/` | Tests, and `fixture/`, a local site with known faults |

- **A new check** is an `add({ … })` in `core/filters.ts`, a line in `core/severity.ts` if it is an issue, and a page in
  `test/fixture/server.ts` that triggers it.
- **A new tool** goes in `node/tools.ts`; the command line, the interface and MCP all use that list.
- Keep `core/` and `node/` free of runtime dependencies.
- Interface texts live at the top of `ui/app.js`, in English and Spanish. A test checks that both have the same keys.
- Do not copy texts or code from other crawlers.

To publish a version, change it in `package.json`, `node/mcp.ts` and the user agent in `core/crawler.ts` (a test checks
they match), then push a tag such as `v1.0.1`. GitHub Actions builds the apps and creates the release.
