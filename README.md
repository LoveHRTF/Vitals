# Vitals

**Everything your Mac is doing, on one screen.**

A free, open-source hardware monitor for Apple silicon. No accounts, no cloud, no subscriptions.

## Why Vitals

- **Complete live view:** Per-core CPU, GPU, memory, watts, temps, fans, disks, network, battery, and processes—refreshed every second.
- **Time travel:** Jump from 5 minutes to 30 days, zoom into spikes, and pin notes.
- **Watch your way:** Dashboard, menu bar panel, floating window, or any browser on your local network.
- **Customizable:** Rearrange cards, track 40+ metrics, and pick from 6 themes (Light/Dark, English/Chinese).
- **Private and open:** Data stays on your Mac. Never guesses missing sensors. Export via CSV, JSON, HTTP API, or Prometheus.

## Get Started

Requires Apple silicon and macOS 14+. Download from [Releases](https://github.com/LoveHRTF/Vitals/releases) or build from source.

## Unlock More

- **Power and frequency:** Install the helper once in Settings, under "Collector diagnostics".
- **Disk health:** Run `brew install smartmontools`.
- **Other devices:** In Settings, turn on "Local network access" and generate a token.

## Build from Source

Requires Rust, Node.js, the Xcode Command Line Tools, and the Tauri CLI (`cargo install tauri-cli`).

```sh
scripts/build-app.sh             # signed, for this Mac
scripts/build-app.sh --release   # signed and notarized, for everyone
```

Output: `target/release/bundle/macos/Vitals.app` and `dist/Vitals-<version>-macos-arm64.zip`.

A release needs a "Developer ID Application" certificate in the keychain and notary credentials saved once:

```sh
xcrun notarytool store-credentials vitals-notary --apple-id <Apple ID> --team-id <Team ID>
```

The engine also runs without the app:

```sh
./target/release/vitalsd --serve              # then open http://127.0.0.1:8787
./target/release/vitalsd --install-service    # start at login
```

## Contribute

- **Report:** If a value is wrong or missing, run `./target/release/vitalsd --probe` and open an issue with the output, your Mac model, and your macOS version.
- **Test:**

  ```sh
  npm ci --prefix web
  (cd web && npx playwright install chromium)
  npm --prefix web test
  cargo test -p vitals-app
  ```

## License

Apache-2.0. See [LICENSE](LICENSE).
