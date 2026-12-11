---
'disk-space-saviour': patch
---

Keep main CI green after the regenerable-data release: install `unzip` before
`setup-bun` in the Playwright preview-image container, and give the Bun/macOS
test leg a 420s budget within the existing 70% backstop allowance.
