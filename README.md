<h1 align="center">Vitals</h1>

<p align="center">
  Ann open-source hardware monitor for Apple silicon.<br>
  No accounts, cloud services, or subscriptions.
</p>

<p align="center">
  <strong><a href="https://github.com/LoveHRTF/Vitals/releases">Download for macOS</a></strong> ·
  <a href="#optional-setup">Optional setup</a> ·
  <a href="LICENSE">Apache 2.0</a>
</p>

<p align="center">
  <img width="1080" alt="Six Vitals themes with light and dark appearances, showing CPU, GPU, memory, power, temperature, fan, and disk readings" src="https://github.com/user-attachments/assets/80dc1e5a-b3ad-4a19-b2fe-47638cc5f776">
</p>

<p align="center">
  <sub>Requires a Mac with Apple silicon running macOS 14 or later.</sub>
</p>

## Monitor your Mac

Track **40+ metrics** across CPU, GPU, memory, power, temperature, fans, and disks. Six themes with light and dark options.

<p align="center">
  <img width="1080" alt="Vitals hardware monitoring dashboard with individual metric cards" src="https://github.com/user-attachments/assets/b51ad37a-7161-46cd-b42d-eb3ea9ac9928">
</p>

## Access your metrics

Export as **CSV or JSON** for analysis, or use the **HTTP API** or **Prometheus** to integrate Vitals with your monitoring tools.

You can also [set up token-based access](#optional-setup) to check readings from another device on your local network.

<p align="center">
  <img width="1080" alt="Accessing Vitals hardware metrics over a local network" src="https://github.com/user-attachments/assets/7415c803-1921-46d2-97b3-52e5b3557115">
</p>

## Get started

[Download Vitals from Releases](https://github.com/LoveHRTF/Vitals/releases) or build it from source.

### Optional setup

| Feature | How to enable it |
| --- | --- |
| Power and frequency | Open **Settings → Collector diagnostics** and install the helper once. |
| Disk health | Run `brew install smartmontools` in Terminal. |
| Local network access | Turn on **Local network access** and generate a token. |

## License

Vitals is licensed under the [Apache License 2.0](LICENSE).
