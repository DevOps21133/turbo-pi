# Turbo Pi

**[Pi](https://pi.dev), with a turbo: a web browser the model drives itself, and a remote control in your pocket.**

One Pi package, two superpowers:

- **A browser of its own.** Ask "open Hacker News and tell me the top story" and the model opens the page, reads it,
  clicks, types and searches, with 13 tools. Pages arrive as clean text with numbered links and buttons, which is
  why even a small local model can use it. The browser is the Blood browser: written from scratch, no Chrome
  underneath.
- **Remote control.** Type `/remote`, scan the code with the Android app, and talk to your running Pi session from
  the sofa, by text or by voice. This is [Pi Remote Control](https://github.com/DevOps21133/pi-remote-control) 1.2.0.

Site with the long story and the bad jokes: **https://devops21133.github.io/turbo-pi/**

## Install

```bash
# 1. Pi itself, version 1.12 or newer
npm install -g @earendil-works/pi-coding-agent

# 2. the turbo
pi install git:github.com/DevOps21133/turbo-pi

# 3. go
pi
```

To update later: `pi update --extensions` (a plain `pi update` skips packages).

If you already installed `pi-remote-control` on its own, remove it first (`pi remove git:github.com/DevOps21133/pi-remote-control`): Turbo Pi brings `/remote` with it.

Then try:

```
open news.ycombinator.com and tell me the three top stories
search wikipedia for Grace Hopper and tell me when she was born
/remote
```

| In Pi | What it does |
|---|---|
| just ask for a website | the model uses the `browser_*` tools |
| `/browser` | is the browser ready, and how you approve an action |
| `/remote` | show the code for the phone app (`/remote stop` ends it) |
| `/turbo` | what is inside |

For the phone: [download the Android app](https://devops21133.github.io/pi-remote-control/pi-remote-control.apk) (Android 8 or newer, 0.3 MB), or open the address from `/remote` in any phone browser.

## The browser, honestly

It is young. What you should know before you rely on it:

- **Linux on x86-64 only.** The browser comes as one ready program (`bin/bb-linux-x64`, 10 MB). On other systems
  the remote control works and the browser tools are simply absent. Its source code is not in this repository yet.
- **It is its own engine.** Most everyday sites work: Wikipedia, GitHub, Hacker News, docs, forms, logins, pages
  built by scripts. Sites behind bot checks (Cloudflare challenges and the like) stay closed, a few heavy sites
  run out of time, and there are no downloads, uploads or WebAssembly yet.
- **Tested with a local model.** In a test run on a home PC, a local Qwen model driving Pi solved 46 of 46 web tasks
  with it in 11 minutes: reading, searching, forms, logins, tabs, a shop cart, pages that change by script. The run
  before had 45: a demo shop's login failed, which led to the browser fixes in 1.0.1. That is 46 tasks on a dozen
  sites, not the whole web.
- **You stay in charge.** Signing in, paying, sending and deleting stop with "APPROVAL NEEDED" until you approve
  them in a terminal; `/browser` shows the command. Typed passwords are masked in the browser's log.
- The 13 tools: `browser_open` `browser_snapshot` `browser_click` `browser_type` `browser_press` `browser_select`
  `browser_scroll` `browser_back` `browser_read` `browser_tabs` `browser_tab` `browser_settings` `browser_screenshot`.
  Together their descriptions cost the model about 1,500 tokens.
- `TURBO_PI_BROWSER=/path/to/bb` uses another copy of the browser.

## Remote control, in short

`/remote` opens a free Cloudflare quick tunnel from your computer and shows a QR code. No server, no account.
Anyone with the code can type into your Pi session, so treat it like a password. Everything else, including a fixed
address through your own server, is in the [Pi Remote Control README](https://github.com/DevOps21133/pi-remote-control#readme).

## Why "Turbo"?

Because "Pi with two extensions" does not fit on a hoodie. Set `TURBO_PI_HEADER=0` if you prefer Pi's own start screen.

## Credits

This is an independent community project. It is not made or endorsed by the Pi team.

- **[Pi](https://github.com/earendil-works/pi)** by Mario Zechner and the team at Earendil is the agent all of this
  plugs into. Its extension API is what makes it possible.
- The browser is written in the Blood language and uses the BloodJS script engine. Licenses of everything compiled
  into it are in `licenses/`, the overview is in [THIRD-PARTY.md](THIRD-PARTY.md).

MIT license.
