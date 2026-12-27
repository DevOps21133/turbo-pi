# What Turbo Pi is built on

Turbo Pi is an independent community project. It is not made or endorsed by the Pi team.

| Part | By | License | Where |
|---|---|---|---|
| [Pi](https://github.com/earendil-works/pi), the terminal agent this package extends. Not included: you install it yourself. | Mario Zechner and the team at Earendil | see its repository | [pi.dev](https://pi.dev) |
| Blood language and its standard library, compiled into `bin/bb-linux-x64` | Anomaly | MIT | `licenses/Blood-LICENSE.txt`, `licenses/Blood-THIRD-PARTY-NOTICES.md`, `licenses/UNICODE-LICENSE.txt` |
| BloodJS, the script engine inside the browser, compiled into `bin/bb-linux-x64` | Julio | MIT | `licenses/BloodJS-LICENSE.txt` |
| [cloudflared](https://github.com/cloudflare/cloudflared), the tunnel `/remote` uses. Not included: fetched from Cloudflare's releases on first use. | Cloudflare | Apache 2.0 | |
| [ZXing](https://github.com/zxing/zxing), which reads the QR code in the Android app (the app lives in [pi-remote-control](https://github.com/DevOps21133/pi-remote-control)) | ZXing authors | Apache 2.0 | |

Everything else in this repository is MIT, see `LICENSE`.
