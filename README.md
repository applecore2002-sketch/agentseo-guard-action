# AgentSEO Guard Static HTML Audit

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Runtime: Node 20](https://img.shields.io/badge/Runtime-node20-brightgreen.svg)](./action.yml)
[![Dependencies: 0](https://img.shields.io/badge/Dependencies-0-informational.svg)](./dist/index.mjs)

Zero-dependency, offline GitHub Action that audits built static HTML directories (`./dist`, `./out`, etc.) across 6 technical SEO & GEO signals. Writes pull request annotations and a structured Markdown report directly to `$GITHUB_STEP_SUMMARY` with no headless browser, no external API calls, and no telemetry.

## 3-Line Starter Workflow

```yaml
- uses: actions/checkout@v4
- uses: applecore2002-sketch/agentseo-guard-action@v1
  with:
    dir: ./dist
```

## 6 Static HTML Signals Checked

Parses raw HTML files locally without executing JavaScript or launching a browser:

| Signal | Rule | Severity |
| :--- | :--- | :--- |
| `<title>` | Present and non-empty (`error`); recommended length `45-65` chars (`warning`) | `error` / `warning` |
| `<meta name="description">` | Present and non-empty (`error`); recommended length `120-155` chars (`warning`) | `error` / `warning` |
| `<link rel="canonical">` | Present with a valid public `https://` URL (blocks `http://`, `localhost`, private/metadata IPs) | `error` |
| `<meta property="og:image">` | Present (`warning` if missing) with a valid public `https://` URL (`error` if invalid) | `warning` / `error` |
| `<script type="application/ld+json">` | Present (`warning` if missing), valid JSON (`error` if malformed), includes `@context` and `@type` (`warning`) | `error` / `warning` |
| Primary `<h1>` | Exactly one non-empty `<h1>` (`error` if missing/empty; `warning` if more than one) | `error` / `warning` |

Non-rendered markup (`<!-- comments -->`, `<script>`, `<style>`, `<textarea>`) is stripped before evaluating title, meta, canonical, and heading tags so commented-out snippets do not trigger false results.

## Inputs

| Input | Default | Description |
| :--- | :--- | :--- |
| `dir` | `./dist` | Relative directory containing built `.html` / `.htm` files to scan. |
| `min-score` | `80` | Minimum average score (`0-100`) required across audited pages. |
| `fail-on-error` | `true` | Exit with code `1` when any `error`-level issue is found or `score < min-score`. Set to `false` for report-only mode. |
| `ignore-paths` | `/thank-you/` | Comma- or newline-separated path fragments to skip (case-insensitive substring match). |

## Outputs

| Output | Description |
| :--- | :--- |
| `score` | Average integer score (`0-100`) across all checked HTML files. |
| `pages-checked` | Number of HTML files audited after applying `ignore-paths`. |
| `issues-count` | Total count of `error` and `warning` findings across audited files. |
| `status` | Overall audit state: `pass`, `fail`, `skipped`, or `error`. |

## Full Workflow Example

```yaml
name: Static SEO Guard
on:
  pull_request:
  push:
    branches: [main]

jobs:
  seo-audit:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      # Run your static site build step here (outputs to ./dist)
      - name: Run AgentSEO Guard
        id: seo
        uses: applecore2002-sketch/agentseo-guard-action@v1
        with:
          dir: ./dist
          min-score: '85'
          fail-on-error: 'true'
          ignore-paths: |
            /thank-you/
            /404.html
      - name: Print outputs
        if: always()
        run: |
          echo "Status: ${{ steps.seo.outputs.status }}"
          echo "Score: ${{ steps.seo.outputs.score }}/100"
          echo "Pages: ${{ steps.seo.outputs.pages-checked }}"
          echo "Issues: ${{ steps.seo.outputs.issues-count }}"
```

## Run Locally (Node.js 20+)

No install step is required because `dist/index.mjs` uses only Node built-in modules (`node:fs`, `node:path`, `node:url`):

```bash
node dist/index.mjs --dir ./dist --min-score 80 --fail-on-error true --ignore-paths /thank-you/
```

Run the test suite:

```bash
node --test tests/action.test.mjs
```

## Privacy, Security & Honest Scope

- **100% offline & read-only:** Reads local HTML files inside the target directory, skips symlinks, blocks relative traversal outside the working directory, makes zero outbound network requests, and sends no telemetry.
- **No external dependencies:** Ships as a single self-contained ES module (`dist/index.mjs`) with zero third-party packages and no install scripts.
- **Static HTML only:** Evaluates built HTML output directly. Metadata injected client-side by JavaScript is outside scope.
- **No ranking promises:** Reports technical HTML metadata hygiene only. It does not promise search engine indexing, placement, or traffic outcomes.

## Free Action vs Self-Hosted Worker + Remote MCP Pro Kit

| Option | Price | What You Get |
| :--- | :--- | :--- |
| **GitHub Action (this repo)** | Free (MIT) | Offline 6-signal CI/CD HTML audit, PR annotations, `$GITHUB_STEP_SUMMARY` report, and action outputs. |
| **Public MCP Sandbox** | Free | Browserless Remote MCP endpoint (`audit_page_seo`, `propose_seo_diff`, `approve_and_export_patch`, `revert_seo_patch`) via [agentseo-guard-mcp](https://github.com/applecore2002-sketch/agentseo-guard-mcp). |
| **Self-Hosted Worker + Remote MCP Pro Kit** | `$29` Solo / `$79` Agency (one-time, zero subscription) | 13-file self-hosted Cloudflare Worker + Remote MCP bundle for private team deployments, deterministic Git unified diff generation, human approval export, and byte-exact revert patches. See [AgentSEO Guard](https://agentseo-guard.applecore-mcp.workers.dev/). |

## License

[MIT](./LICENSE) © 2026 LocaFact
