# Desktop tool connections verification

Verified on 2026-12-18 on Windows. The end-to-end check ran against commit
`4815c27`; the same change was rebased onto `dev` as `123c52105` for this pull
request, and the rebased branch passed the checks listed below. The screenshots
in the pull request were captured on the rebased branch. The app ran as an
isolated development instance with its own user data directory and a remote
debugging port. The checks used real mouse events on visible DOM elements; they
did not call navigation functions, the WeChat IPC channel, or replace the
channel list directly.

## Flow

| Scenario                    | Action and observed result                                                                                                                                                                                                                                                                                                                                                               |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Sidebar entry               | Clicked 「工具连接」 in the desktop sidebar. The main area opened the connections page with the heading 「工具连接」, the hint 「管理已注册的通讯工具，在各自的管理页完成登录与设置。」, and a card list starting with 「微信连接」.                                                                                                                                                     |
| Registered plugin           | The isolated profile had a previously installed local plugin fixture 「QA 通讯插件」 declaring `alpha` and `beta` bot channels. The connections page showed it once, after WeChat, with the subtitle `Alpha · Beta`. Clicking the row opened the plugin's management page, which lists the `Alpha` and `Beta` channels. No sidebar code changed between registrations.                   |
| WeChat bridge stopped       | With no bridge listening on the configured loopback port `28747` or the default port range, clicked 「微信连接」. The page displayed: 「微信桥接未运行或无法访问。请打开绑定的 Kettu 宿主会话，让助手连接微信，然后重新点击「微信连接」。」                                                                                                                                              |
| WeChat bridge running       | Started the original `kettu-wechat-bridge/index.js` with an isolated data directory and empty secrets on port `28747`, then clicked 「微信连接」. The page displayed 「已在浏览器打开微信管理页。」. The system Edge browser requested `/` (200, document) and `/qrcode.js` (200, script), then polled `/api/state` (200). The main process probed `/api/state` before opening the page. |
| Other local service on port | Unit tests start local HTTP services on other ports and verify that responses with a wrong content type, a different `pageUrl`, `hostRunning: false`, or a non-boolean `connected` field are rejected and never treated as the bridge.                                                                                                                                                   |

## Themes and sizes

The connections page was checked at `1280 × 820` and `680 × 560` in both light
and dark themes. At both sizes the page and sheet had no horizontal overflow
(`scrollWidth === clientWidth`), both connection rows fitted inside the 704 px
and 614 px wide card, and the card background and heading color followed the
light and dark theme tokens.

## Checks run

- `pnpm format:check` passed.
- `pnpm lint` passed with one pre-existing warning in
  `antigravity-login-dialog.tsx`.
- `pnpm typecheck` passed (with an 8 GB Node heap for the web project).
- `pnpm build` passed.
- `pnpm exec vitest run src/main/wechat-management.test.ts src/shared/sidebar-nav-hidden.test.ts src/main/settings.test.ts src/main/sync/provider.test.ts`
  passed: 4 files, 240 tests. The new `wechat-management.test.ts` covers a port
  from `KETTU_WECHAT_DATA_DIR`, a port under `KETTU_WECHAT_ROOT`, malformed
  bridge states, and a stopped bridge.
- The full `pnpm test` run is not green on this Windows host because of existing
  environment and platform issues unrelated to this change, including symlink
  `EPERM`/`EACCES` failures, the host's malformed `GIT_CONFIG_KEY_0` environment
  variable, and Windows path-separator assertions.

## Isolation boundaries

This was a development instance, not an installed release build, and it used the
locally cached Electron 45.7.0 runtime instead of the package's pinned 44.9.2.
The plugin fixture and its stored registry entry came from an earlier isolated
verification, and the WeChat bridge ran with empty credentials. QR login and
message delivery were not exercised.
