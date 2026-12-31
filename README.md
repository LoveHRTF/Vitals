# Vitals

Vitals is a hardware monitor for Mac computers with Apple silicon.
It shows the condition of your Mac in one dashboard.
You can open the same dashboard in the app, or in a browser on your other devices.

Current version: 0.5.0. License: Apache-2.0.

## Purpose

macOS gives you hardware data in many different tools.
One tool shows the processor load. Other tools show the temperature, the power, or the disk condition.
Vitals puts this data in one place.

Vitals has three aims:

1. **Show the full condition of the Mac.**
   Each part of the Mac has a card: processor, memory, graphics, power, temperature, fans, disks, network, battery, and processes.
2. **Keep a record.**
   Vitals keeps the measurements on your Mac.
   You can look at the last 5 minutes or at the last days.
   Thus you can find the time when a problem started.
3. **Show the same dashboard on each of your devices.**
   The app and the browser page are the same dashboard.
   One switch makes the dashboard available on your local network.

## What you can do

- Monitor the Mac live. Vitals takes one sample each second.
- Select a time range from 5 minutes to 30 days, or set a range of your own.
- Open a card to see larger charts. You can zoom and add a note to a time or to a time range. You can also export the data as CSV or JSON.
- Arrange the dashboard. You can move the cards, change their size, and select the cards that you see.
- Add cards for more than 40 other measurements.
- Use the menu bar panel to see the cards without the main window.
- Use the floating window to keep a small set of charts above all other windows.
- Open the dashboard from a phone, a tablet, or a second computer. A sign-in page asks for an access token.
- Select one of six visual themes. Most themes have a light mode and a dark mode.
- Use the interface in English or in Chinese.
- Read the data from your own tools through an HTTP API and a Prometheus endpoint.

## Design principles

These principles control the decisions in this project.

- **The Mac is the source of data.**
  Vitals reads the values that macOS and the hardware report.
  It does not use a table of Mac models.
  The aim is one program for each Mac with Apple silicon.
- **No value is better than an incorrect value.**
  If Vitals cannot read a value, the card shows "—".
  Some Mac computers do not have fans or a battery. Then the card for that part does not show.
- **Your data stays on your Mac.**
  Vitals has no account and no cloud service.
  It does not send your data to the internet.
- **The defaults are safe.**
  At first, only the Mac itself has access to the dashboard.
  Network access stays off until you set it to on.
  Other devices must sign in with a token.
- **Vitals only reads.**
  It does not change the fan speed or other hardware settings.
- **The load must be small.**
  A monitor must not become a load on the system that it monitors.
  Settings shows the processor use and the memory use of Vitals itself.

## What Vitals does not do

- Vitals does not send alerts or notifications.
- Vitals does not control hardware.
- Vitals does not operate on a Mac with an Intel processor.
- Vitals does not show more than one Mac in one dashboard. Each Mac has its own Vitals.
- Vitals does not encrypt the network connection. Use network access only on a network that you trust.

## Status

Vitals is in development.

- One model has a full check on real hardware: a Mac with an M5 Max processor and macOS 27.
- For the other processors from M1 to M6, the tests use public data from real computers.
- If you use a different model, your report helps. See [Contributing](#contributing).

## Requirements

To use Vitals:

- A Mac with Apple silicon.
- macOS 14 or later.

To build Vitals:

- Rust
- Node.js
- Xcode Command Line Tools
- Tauri CLI (`cargo install tauri-cli`)

Optional: `smartmontools` (`brew install smartmontools`).
With this tool, Vitals shows the temperature and the condition of each disk, external disks included.

## Build

Do this command in the top directory of the repository:

```sh
scripts/build-app.sh
```

The script builds the interface, the server, and the app. Then it signs the app and makes a package.

| Result | Use |
|---|---|
| `target/release/bundle/macos/Vitals.app` | The app for this Mac. |
| `dist/Vitals-<version>-macos-arm64.zip` | The package for a different Mac. |

Give only the zip file to other persons.
Do not copy the files from `target/release` by themselves, because macOS does not open them on a different Mac.

### First start on a different Mac

The package has an ad hoc signature, not an Apple developer certificate.
Thus macOS stops the app one time.

- macOS 15 or later: Open the app. Then go to System Settings > Privacy & Security and click "Open Anyway".
- macOS 14: Control-click the app. Click Open, then click Open again.
- As an alternative, do this command in Terminal: `xattr -dr com.apple.quarantine /Applications/Vitals.app`

After this, the app opens normally.

## Use

1. Open `Vitals.app`. The main window shows the dashboard.
2. Click a card to see its detail view.
3. Drag a card to move it. Drag the lower right corner of a card to change its size.
4. Click the Settings button at the top right to change the settings.
5. Click the button to the left of the Settings button to change to the floating window.

### Use the server without the app

The server is one program. It also operates without the app:

```sh
./target/release/vitalsd --serve
```

Then open `http://127.0.0.1:8787` in a browser.

To start the server automatically when you log in:

```sh
./target/release/vitalsd --install-service
```

To remove this automatic start:

```sh
./target/release/vitalsd --uninstall-service
```

For the other command-line options, see [docs/REFERENCE.md](docs/REFERENCE.md).

## Access from other devices

1. Open Settings on the Mac.
2. In "Service and access", set "Local network access" to on.
3. In "Access tokens", click "Generate token". Make one token for each device.
4. On the other device, open the address that Settings shows.
5. Type the token on the sign-in page.

You can replace or delete a token at any time.
When you do this, the device that used the token must sign in again.

> **Caution:** The connection is plain HTTP. A person on the same network can read the token.
> Use this function only on a network that you trust.

## Power data

macOS gives some values only to a program with administrator rights.
These values are the processor power, the graphics power, the processor frequency, and the graphics load.

To get these values:

1. Open Settings.
2. Find "Collector diagnostics".
3. Click "Install" for the privileged helper.
4. Type the administrator password one time.

The helper is optional. Without the helper, these values show "—" and all other cards operate normally.

To remove the helper:

```sh
sudo launchctl bootout system/com.vitals.helper
sudo rm /Library/LaunchDaemons/com.vitals.helper.plist /Library/PrivilegedHelperTools/vitals-helper
```

## Configuration and data

Vitals keeps all its files in one directory:

```
~/Library/Application Support/Vitals/
```

| File | Contents |
|---|---|
| `config.json` | The settings and the access tokens. Only your user account can read this file. |
| `vitals.db` | The measurements and the notes. |

- Vitals keeps the measurements for 7 days. You can change this time in Settings ("Data retention").
- The access tokens are plain text in `config.json`. They are not in the Keychain.
- To use a different directory, set the environment variable `VITALS_HOME`.

## Project structure

```
server/        The server (vitalsd): collectors, storage, and API. Also the privileged helper.
app/           The Mac app: windows, menus, and the menu bar icon.
web/           The dashboard interface.
scripts/       The build script.
tests/         The interface tests.
third_party/   A library with a local change.
docs/          The design, the reference, and the development records.
```

## Development

Install the test dependencies one time:

```sh
npm ci --prefix web
(cd web && npx playwright install chromium)
```

Do all the tests:

```sh
npm --prefix web test
cargo test -p vitals-app
```

The first command builds the interface and the server. Then it does the unit tests of the server and the interface tests.
Each interface test starts its own server with temporary data. The tests do not change your data.

## Documentation

The documents in `docs/` are in Chinese.

| Document | Contents |
|---|---|
| [REFERENCE.md](docs/REFERENCE.md) | Command-line options, API, data source of each measurement, and the status of each processor. |
| [DESIGN.md](docs/DESIGN.md) | The design of the server, the app, and the interface. |
| [TEST-PLAN.md](docs/TEST-PLAN.md) | The test cases. |
| [IMPLEMENTATION_LOG.md](docs/IMPLEMENTATION_LOG.md) | The record of each change. |
| [IMPLEMENTATION_PUZZLE.md](docs/IMPLEMENTATION_PUZZLE.md) | Open questions and the reasons for decisions. |

## Contributing

Reports and changes are welcome.

**If a value is incorrect or does not show:**

1. Do this command: `./target/release/vitalsd --probe`
2. Open an issue.
3. Put the full output of the command in the issue.
4. Tell us the Mac model and the macOS version.

The output contains the model and the sensors of the Mac. It does not contain the serial number.

**If you change the code:**

1. Make sure that all the tests are successful.
2. Add a test for the change.
3. Describe the purpose of the change in the pull request.

## License

Vitals has the Apache License 2.0. See [LICENSE](LICENSE).
