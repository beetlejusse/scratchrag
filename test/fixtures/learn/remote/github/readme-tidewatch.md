<h1 align="center">
  <img src="./public/logo.svg" width="96" alt="Tidewatch logo"><br>
  Tidewatch
</h1>

<p align="center">
  <a href="https://github.com/miraokafor/tidewatch/actions"><img src="https://github.com/miraokafor/tidewatch/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="https://github.com/miraokafor/tidewatch/stargazers"><img src="https://img.shields.io/github/stars/miraokafor/tidewatch?style=social" alt="Stars"></a>
</p>

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT) [![Deploy](https://img.shields.io/badge/deploy-vercel-black)](https://vercel.com)

> Tide charts for sailors that keep working when the signal does not.

![Tidewatch on a phone](./docs/screenshot.png)

## Features

- Tide predictions for 1,200 harbours, cached for offline use
- Works as an installable PWA on iOS and Android
- Built with **Next.js**, IndexedDB and a service worker

## Getting started

```bash
pnpm install
pnpm dev
```

```ts
import { predict } from "tidewatch";
const tides = predict({ harbour: "Porto", days: 7 });
```

## How it works

Harmonic constants for each harbour are bundled at build time, so predictions are computed
on the device. See [the architecture notes](docs/architecture.md).

## License

MIT
