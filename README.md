<p align="center"><img src="assets/icon.png" width="96" height="96" alt=""></p>
<h1 align="center">Pengu Spider</h1>
<p align="center">An SEO crawler for your desktop and for AI agents.<br>Runs on your computer. No account, no tracking, no limits by plan.</p>

![Pengu Spider with a crawl open: the URL table, the issues found and one URL in detail](docs/screenshot.png)

Give it an address and it follows the links of the site, as a search engine would. It then tells you what is wrong, on
which pages, and how to fix it: broken links, redirects, titles, descriptions, headings, canonicals, hreflang,
indexability, duplicate content, images, structured data, security headers, and what AI crawlers may read.

An AI agent can do the same through MCP: Claude, Cursor or any other client can run crawls and read the results.

[Español más abajo](#español)

## Install

Download the file for your system from the [latest release](https://github.com/Pengu-Insights/pengu-spider/releases/latest).

| System | File |
|---|---|
| Windows 10 and 11 | `Pengu-Spider-Setup-….exe`, or the `.zip` to run it without installing |
| macOS, Apple silicon | `…-mac-arm64.dmg` |
| macOS, Intel | `…-mac-x64.dmg` |
| Linux | `…-linux-x86_64.AppImage` |

**The apps are not signed with a paid certificate, so your system will warn you the first time.**

- Windows: "Windows protected your PC" → **More info** → **Run anyway**.
- macOS: open it once, then go to **System Settings → Privacy & Security** and choose **Open Anyway**.
- Linux: `chmod +x` the file, then run it.

You can check that a file was built from this source by GitHub, and not changed since:

```bash
gh attestation verify <file> --repo Pengu-Insights/pengu-spider
```

The app does not update itself. New versions are on the releases page.

## Use it

1. Type an address and press **Crawl**. **Options** has JavaScript rendering, sitemaps, subdomains and more.
2. **Issues** lists what it found, most serious first. Open one to read what it means and how to fix it, and press
   **Show URLs** to see the pages.
3. Click a URL for its details, the links in and out, its headers and how its snippet may look.
4. **AI bots** shows what GPTBot, ClaudeBot, PerplexityBot and others may read according to robots.txt.
5. **Export** writes CSV files, an XML sitemap, or the pages as Markdown.

Rendering JavaScript uses the Chrome or Edge you already have. The interface is in English and Spanish; report texts
and column names are in English.

## Connect an AI agent (MCP)

The app's **Connect an AI agent** button shows these with the right paths for your computer.

**With the window open.** Any client that supports Streamable HTTP can use `http://localhost:7777/mcp`. In Claude Code:

```bash
claude mcp add --transport http pengu-spider http://localhost:7777/mcp
```

**Without the window open.** For clients that start servers themselves, such as Claude Desktop or Cursor. This is the
Windows installer's path; the button gives yours:

```json
{
  "mcpServers": {
    "pengu-spider": {
      "command": "C:\\Users\\YOU\\AppData\\Local\\Programs\\pengu-spider\\Pengu Spider.exe",
      "args": ["C:\\Users\\YOU\\AppData\\Local\\Programs\\pengu-spider\\resources\\app.asar\\dist\\cli.js", "mcp"],
      "env": { "ELECTRON_RUN_AS_NODE": "1" }
    }
  }
}
```

The Linux AppImage has no fixed path inside, so use the window or run from source there.

There are 21 tools. The usual path is `crawl_site` → `get_issues` → `query_urls` → `get_url`. Others compare two
crawls, check TLS and DNS, compare a page before and after JavaScript, test what each bot is served, and export.

## Run from source

Needs [Node.js](https://nodejs.org) 22.18 or later. The crawler, its command line and its MCP server have no
dependencies, so there is nothing to install for them:

```bash
git clone https://github.com/Pengu-Insights/pengu-spider.git
cd pengu-spider
node cli.ts crawl https://example.com --max 200   # prints JSON
node cli.ts serve --open                          # the same interface, in your browser
node cli.ts mcp                                   # MCP server on stdio
node cli.ts                                       # every command
```

`--fail-on "Issue:High"` makes the command exit with code 10 when it finds a serious issue, for use in CI.

For the desktop app: `npm install`, then `npm start` to run it or `npm run package` to build the installer into `out/`.

## Your data

- Crawls and exports stay in a folder on your computer: `%APPDATA%\Pengu Spider` on Windows,
  `~/Library/Application Support/Pengu Spider` on macOS, `~/.config/Pengu Spider` on Linux. Set `PENGU_SPIDER_HOME` to
  use another one. Uninstalling leaves the folder in place.
- There is no telemetry and no server of ours. The app sends requests to the site you crawl, to the external links on
  it (you can turn that off), and to your DNS resolver.
- The interface and the MCP server listen on this computer only. See [SECURITY.md](SECURITY.md).

## What to know before you trust a number

- **Severity is an opinion.** It comes from general SEO practice, listed in [`core/severity.ts`](core/severity.ts). It
  does not know which pages matter to you.
- **These are estimates:** sentence count, Flesch readability, pixel widths, near duplicates and link score. On Spanish
  text the Flesch score is less reliable than on English.
- **robots.txt is not the whole story.** The AI bots tab reads the site's rules. A firewall can still block a bot. The
  `compare_bot_views` tool imitates each bot from your computer, which finds many blocks, but a firewall that checks
  the bot's IP address may treat the real one differently.
- **Size.** The largest crawl tested is 10,000 small pages on a local server: about 10 seconds and 300 MB of memory. Real
  sites are slower and heavier. Crawls are kept in memory, so very large sites are not what this is for.
- **Not included:** Google Analytics, Search Console and PageSpeed data, backlinks, rankings, spelling and grammar, and
  scheduled crawls.

Filter and column names are close to those of Screaming Frog SEO Spider on purpose, so existing spreadsheets keep
working and results can be compared. "Reference crawler" in the code comments means that program. Pengu Spider is an
independent project: it is not affiliated with or endorsed by Screaming Frog Ltd, and contains none of its code.

Crawl only sites you own or are allowed to audit. The crawler obeys robots.txt by default and makes 5 requests at a time.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Bugs and ideas go in
[issues](https://github.com/Pengu-Insights/pengu-spider/issues).

Made by [Pengu Insights](https://www.penguinsights.io). [MIT license](LICENSE); the Pengu name and logo are not part of it.

---

## Español

**Pengu Spider es un rastreador SEO de escritorio, también para agentes de IA.** Se ejecuta en tu ordenador, sin
cuenta y sin seguimiento. Escribes una dirección, recorre el sitio por sus enlaces y te dice qué falla, en qué páginas
y cómo arreglarlo.

**Instalar.** Descarga el archivo de tu sistema desde la
[última versión](https://github.com/Pengu-Insights/pengu-spider/releases/latest): `.exe` en Windows, `.dmg` en macOS
(`arm64` para Apple silicon, `x64` para Intel) y `.AppImage` en Linux. La aplicación no lleva un certificado de pago,
así que el sistema avisará la primera vez:

- Windows: «Windows protegió su PC» → **Más información** → **Ejecutar de todas formas**.
- macOS: ábrela una vez y después elige **Abrir igualmente** en **Ajustes del Sistema → Privacidad y seguridad**.
- Linux: dale permiso con `chmod +x` y ejecútala.

**Usar.** Escribe la dirección y pulsa **Rastrear**. En **Problemas** está lo que encontró, de más a menos grave, con su
explicación y cómo arreglarlo. En **Bots de IA**, lo que pueden leer GPTBot, ClaudeBot y otros. **Exportar** guarda CSV,
un sitemap XML o las páginas en Markdown. La interfaz está en español e inglés; los textos de los informes, en inglés.

**Conectar un agente.** El botón **Conectar un agente de IA** muestra el comando con las rutas de tu ordenador. En
Claude Code, con la ventana abierta:

```bash
claude mcp add --transport http pengu-spider http://localhost:7777/mcp
```

**Tus datos.** Los rastreos se quedan en tu ordenador. No hay telemetría ni servidor nuestro. Rastrea solo sitios tuyos
o que tengas permiso para auditar.
