# Security

## Report a problem

Use **Report a vulnerability** in this repository's
[Security tab](https://github.com/Pengu-Insights/pengu-spider/security). It is private. Please do not open a public issue
for it. Fixes go into the latest version only.

## How it is built

- The interface and the MCP server listen on `127.0.0.1` only. Requests with another `Host`, or sent by a web page of
  another origin, are refused, so a site open in your browser cannot drive the crawler.
- There is no password on that local server. Any program running as you on this computer can use it: start crawls, read
  them, and write export files (`.csv`, `.xml`, `.md`) where you can write.
- The window has no access to Node.js. It runs in a sandbox with a strict content security policy, and text from crawled
  sites is inserted as text, never as HTML.
- With JavaScript rendering on, pages of the crawled site run in a headless Chrome or Edge with a temporary profile,
  without your cookies or sessions.
- The crawler follows the links it finds. A page can link to an address inside your network, and checking external links
  would then send it a GET request. Turn off **Check external links** when you crawl a site you do not trust.
- The packaged apps are not signed. Releases are built by GitHub Actions from this repository and carry a build
  attestation: `gh attestation verify <file> --repo Pengu-Insights/pengu-spider`.
