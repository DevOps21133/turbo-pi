# Changelog

## 1.0.1 - 2026-12-27

Browser fixes found by letting a local model shop in a demo store:

- Forms built with React now take what the model types and ticks. Before, such a form still thought its fields
  were empty ("Username is required").
- Things a page made clickable itself get a number the model can click: cart icons, menu entries, tabs, tiles
  (elements with a role like button or tab, or with a click handler of their own).
- A page that assigns `origin` in its script no longer stops there.

## 1.0.0 - 2026-12-27

- First Turbo Pi: one Pi package with a web browser for the model and remote control from the phone.
- Browser: the Blood browser as 13 Pi tools (`browser_open`, `browser_click`, `browser_type`, `browser_read`, ...).
  Bundled for Linux on x86-64.
- Remote: Pi Remote Control 1.2.0 (`/remote`), whose Android app now follows long answers while they are written.
- `/turbo` says what is inside, `/browser` says whether the browser is ready.
