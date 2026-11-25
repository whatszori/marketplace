# WhatsZori Marketplace

[![Index](https://github.com/whatszori/marketplace/actions/workflows/index.yml/badge.svg)](https://github.com/whatszori/marketplace/actions/workflows/index.yml)

The plugins and themes you see in WhatsZori under **Settings → Marketplace**. Everything here is
checked by CI before it's listed, and WhatsZori checks it again when it installs it:

- the app only uses `index.json` if `index.json.sig` is signed with the marketplace key built
  into WhatsZori;
- every file must match the size and SHA-256 the index lists;
- a plugin must be signed by its author, with the key the index names; a later version signed
  with a different key needs a maintainer's OK here, and the user's OK in the app;
- a plugin installed from here is off until the user turns it on and allows what it asks for.

## Layout

```
plugins/
  <id>/
    files/          the built plugin folder, exactly as it's installed (signature.json included)
    listing.json    tags, a link to the source code, screenshots
    screenshot-1.png
themes/
  <id>/
    files/          the theme folder (manifest.json and its CSS)
    listing.json
    icon.svg        optional
index.json          written by CI, don't edit
index.json.sig
```

`listing.json`:

```json
{
  "tags": ["stats", "productivity"],
  "repo": "https://github.com/you/your-plugin",
  "screenshots": ["screenshot-1.png"]
}
```

For a theme, `"icon": "icon.svg"` points at a picture next to `listing.json`. A plugin's icon
comes from its manifest.

## Adding a plugin

1. Build and sign it with the [plugin SDK](https://github.com/whatszori/plugin-sdk):

   ```sh
   npx wz-plugin keygen                       # once; keep the key file private
   npx wz-plugin build --key wz-plugin-signing.key
   ```

2. Fork this repository, copy `dist/<id>/` to `plugins/<id>/files/`, add `listing.json` and,
   ideally, a screenshot.
3. Run `npm install` and `npm run check`.
4. Open a pull request. Say in it what the plugin does and why it needs each permission and site.

Updates work the same way: replace `files/` with the new build, signed with the same key.

## Adding a theme

Copy the theme folder (with its `manifest.json`) to `themes/<id>/files/`, add `listing.json`, run
`npm run check` and open a pull request. Themes are CSS and pictures only.

## What gets listed

- Plugins use plugin API 2 (`"apiVersion": 2`), are signed, and link to their source code.
- They ask only for permissions they use, and list only the sites they need.
- No obfuscated code, no tracking, nothing that sends messages or collects data behind the user's
  back.
- WhatsZori can't send messages from plugins, and plugins that try to work around that or other
  limits are removed.

Plugins signed with the WhatsZori key (`9f0a eff5 cfc2 9b5c`) are shown as published by
WhatsZori.

## Maintainers

On every push to `main`, CI checks everything again, rebuilds `index.json` and signs it with the
`MARKETPLACE_INDEX_KEY` secret. If a listed plugin comes signed with a new key, CI stops until a
maintainer adds `"newKey": "<fingerprint>"` to its `listing.json`.
