# Vitals

**Everything your Mac is doing, on one screen.**

Vitals is a hardware monitor made for Apple silicon. Processor, memory, graphics, power, temperature, fans, disks, network, battery, and processes: every part of your Mac gets a live chart, and they all sit together in one dashboard that you can arrange your way.

No account. No cloud. No subscription. Free and open source.

## Why Vitals

**See the whole machine at once.**
macOS spreads hardware data across half a dozen tools. Vitals puts it in one place, refreshed every second. Watch each performance core and each efficiency core. Read real power draw in watts. Know how hot the chip is and how fast the fans turn.

**Go back in time.**
Vitals remembers. Jump from the last 5 minutes to the last 30 days with one click, zoom into the moment that matters, and pin a note to it. When your Mac ran hot last Tuesday, you can see what it was doing.

**Take it with you.**
The dashboard in the app is the same dashboard in a browser. Flip one switch and check your Mac from your phone on the couch, your tablet in the kitchen, or the laptop next to you.

**Keep it in view.**
Three ways to watch, one set of data:

- **The dashboard**, for the full picture.
- **The menu bar panel**, one click away from any app.
- **The floating window**, a compact strip of charts that stays above everything else while you render, compile, or play.

Each one has its own cards in its own order.

**Make it yours.**
Drag cards where you want them. Stretch the ones you care about. Hide the rest. Add cards for more than 40 extra measurements. Then pick a look:

| Theme | The feel |
|---|---|
| Default | Clean and quiet. |
| Liquid Glass | Translucent, with a soft highlight that follows your pointer. |
| Frosted Glass | Blurred depth and calm colour. |
| Skeuomorphic | Textures and switches you want to touch. |
| Classic Metal | The bright brushed aluminium of early Mac OS X. |
| Sakura Pink | Soft, round, and cheerful. |

Light and dark. English and Chinese.

**Honest numbers.**
Vitals shows what your Mac reports, and nothing else. It never guesses: a value it cannot read shows as "—". A Mac without fans or a battery gets no card for them.

**Yours alone.**
Every measurement stays on your Mac. Vitals has nothing to sign up for and sends nothing anywhere.

**Open by design.**
Export any chart as CSV or JSON. Pull live data into your own tools through an HTTP API, or scrape it with Prometheus.

## Get Vitals

You need a Mac with Apple silicon and macOS 14 or later.

Build it from source with Rust, Node.js, the Xcode Command Line Tools, and the Tauri CLI (`cargo install tauri-cli`):

```sh
scripts/build-app.sh
```

One command builds the app, signs it, has Apple notarize it, and packs it:

| Result | Use |
|---|---|
| `target/release/bundle/macos/Vitals.app` | The app for this Mac. |
| `dist/Vitals-<version>-macos-arm64.zip` | The package to share. It opens on any Mac with a double-click. |

Open it, and your Mac starts talking.

### Set up packaging once

The package is signed with an Apple Developer ID and notarized. Prepare the build Mac one time:

1. Install a "Developer ID Application" certificate in the keychain.
2. Save the credentials for the Apple notary service under the name `vitals-notary`:

   ```sh
   xcrun notarytool store-credentials vitals-notary --apple-id <Apple ID> --team-id <Team ID>
   ```

After that, `scripts/build-app.sh` finds the certificate and the credentials by itself. Each build is sent to Apple and comes back approved in a minute or two.

No Developer ID? The same command still works. The package then carries a local signature, and the person who receives it opens it the first time through System Settings > Privacy & Security > "Open Anyway".

### Unlock the full picture

- **Power and frequency.** In Settings, under "Collector diagnostics", install the helper once. Vitals then shows processor power, graphics power, processor frequency, and graphics load.
- **Disk health.** Run `brew install smartmontools` and every disk reports its temperature and condition, external disks included.
- **Other devices.** In Settings, turn on "Local network access", generate a token, and open the address shown there on your phone or tablet.

### Run it without the app

The engine behind Vitals is a single program:

```sh
./target/release/vitalsd --serve              # then open http://127.0.0.1:8787
./target/release/vitalsd --install-service    # start at login
```

## Join in

Vitals is built in the open, and it gets better with every Mac it meets.

If a value looks wrong or is missing, run `./target/release/vitalsd --probe` and open an issue with the output, your Mac model, and your macOS version.

To work on the code:

```sh
npm ci --prefix web
(cd web && npx playwright install chromium)
npm --prefix web test
cargo test -p vitals-app
```

## License

Apache-2.0. See [LICENSE](LICENSE).
