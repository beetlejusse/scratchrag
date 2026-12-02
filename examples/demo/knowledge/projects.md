---
title: Projects
section: projects
url: /projects
---

# Projects

Side projects Juno has built and still maintains. All three are open source.

## Paperkite

Paperkite is an offline-first Markdown notes app that runs in the browser and installs as a PWA. Notes are stored locally in IndexedDB and sync between devices through a small Go server whenever a connection is available, so the app never shows a loading spinner for your own notes.

Sync uses a conflict-free replicated data type (CRDT), so two devices can edit the same note while offline and merge cleanly later. Juno first wrote the CRDT by hand as a learning exercise, then replaced the text merge with a well-tested sequence algorithm after finding edge cases in very long notes.

The tech stack is TypeScript, React, IndexedDB and service workers on the client, with a Go sync server backed by SQLite. End-to-end encryption is optional and uses the Web Crypto API, so the server only ever stores ciphertext.

Paperkite has around 2,400 weekly active users. Juno's favourite feature is the command palette: press Ctrl+K anywhere to jump to a note, run a search or switch themes. The roadmap for next year covers shared notebooks and a read-only publishing mode for turning a notebook into a small website.

Juno started Paperkite in 2022 after losing a week of notes to a sync bug in another app. The name comes from the paper kites their grandfather built on the beach at Figueira da Foz: light, simple and happy to fly without a tether.

<!-- TODO: add screenshots once the redesign ships -->

## Ferngrid

Ferngrid is a plant-watering system for Juno's balcony. A Raspberry Pi reads soil-moisture sensors in each pot, waters the ferns through small pumps when the soil gets dry, and shows moisture history on a web dashboard.

Each pot is configured with a short YAML file:

```yaml
# pot settings
name: maidenhair-fern
sensor: 3
dry_below: 35 # percent moisture
water_ml: 120
```

Juno wrote about the build, including two flooded pots, in the Small Software newsletter.

## Loomstat

Loomstat is a privacy-friendly web analytics tool for static sites. A 1 KB script counts page views without cookies or personal data, and a single Go binary stores the counts in SQLite and serves a simple dashboard. Juno built it after realising most small sites only need page views, referrers and top pages. It runs on around 300 sites.
