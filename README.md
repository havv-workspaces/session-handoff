# session-handoff

Plugin Claude Code: theo dõi % ngữ cảnh của phiên, khi chạm ngưỡng thì lưu "bộ nhớ" (handoff) bằng skill chuyên dụng, đề xuất `/compact` hoặc `/clear` kèm lý do, sinh resume prompt cho phiên sau, và (chỉ khi bật) tự mở phiên mới làm tiếp.

> TRẠNG THÁI: mới chỉ kiểm thử bằng test tự động và chạy thử hook bằng stdin giả trên Windows. CHƯA chạy thử trong Claude Code thật; xem "Giả định chưa kiểm chứng".

## Cách hoạt động

- Hook `Stop` (và `UserPromptSubmit` dự phòng) chạy `scripts/hook.ts`: đọc đuôi transcript, tính `% = (input + cache_read + cache_creation) / contextWindow` của lần gọi assistant chính mới nhất. Chỉ đọc số liệu (`message.usage`, `model`, `timestamp`, `isSidechain`); không đọc, ghi hay log nội dung hội thoại.
- `mode: remind` (mặc định): chạm `remindAt` (70%) -> `systemMessage` cho người dùng (gợi ý compact hay clear kèm lý do); cùng lời nhắc được đưa vào ngữ cảnh của Claude ở lượt kế tiếp (`additionalContext` của UserPromptSubmit) để Claude chủ động đề xuất. Không chặn Stop; chỉ `auto` mới chặn.
- `mode: auto`: chạm `autoAt` (85%) -> hook chỉ thị Claude chạy skill `handoff` ngay. Nếu `continue: true`, skill gọi `finish`: ghi resume prompt ra `<handoffDir>/<slug>.resume.md` rồi mở phiên mới bằng `claude -p` với argv cố định, prompt đọc từ file và truyền qua STDIN (không bao giờ nằm trong argv).
- Mỗi ngưỡng chỉ kích hoạt một lần mỗi phiên (trạng thái ở `~/.claude/session-handoff/state.json`, tự dọn mục cũ).
- Skills: `handoff` (lưu ngay, thủ công hoặc do hook chỉ thị), `handoff-status` (xem % hiện tại và cấu hình hiệu lực).

## Giới hạn quan trọng

- Hook KHÔNG thể tự gõ `/compact` hay `/clear`. "Tự clear" thực chất = lưu handoff rồi mở phiên mới và bỏ phiên cũ.
- Phiên mới mở bằng `claude -p` chạy headless: không tương tác, không hiện trong khung chat hiện tại, không hỏi quyền. Vì vậy `continue` mặc định `false`; khi tắt, plugin chỉ đưa resume prompt để bạn dán vào phiên mới.
- Nhật ký phiên ngầm: stdout+stderr của phiên headless được ghi vào `<slug>.next.log` cạnh handoff (dòng đầu: thời điểm, chainId, depth, cwd, lệnh cố định; không có prompt hay biến môi trường; xoay vòng ở 5 MB thành `.log.1`). Không ghi mã thoát. Log có thể chứa nội dung dẫn xuất từ hội thoại như handoff: không commit.
- `continueMode: terminal`: `finish` luôn ghi launcher `<slug>.continue.cmd` (Windows) / `.command` (macOS) / `.sh` (Linux) chứa lệnh cố định chạy `claude` TƯƠNG TÁC trong thư mục repo với một prompt khởi đầu ngắn trỏ tới file `.resume.md`; mọi đường dẫn nhúng vào launcher phải chỉ có ký tự an toàn (không có & % ^ " ( ) $ ; ' ! hay dấu backtick), nếu không thì không tạo/mở launcher. Khi `continue: true` + `continueMode: terminal`, plugin mở launcher bằng terminal của hệ điều hành (Windows: `cmd /c start`; macOS: `open -a Terminal`; Linux: x-terminal-emulator, gnome-terminal, konsole, xterm). Không có bộ mở nào dùng được -> không spawn, báo đường dẫn launcher để bạn tự bấm đúp. Launcher luôn được ghi (kể cả `continue: false`) để bạn dùng thủ công.
- Windows: `claude.exe` được spawn thẳng (`shell:false`). Shim `claude.cmd` chỉ chạy qua `shell:true` khi argv hoàn toàn là hằng số (`-p`) và đường dẫn tuyệt đối đã resolve chỉ chứa ký tự an toàn (chữ, số, dấu cách, `_ . :  / -`). Không resolve được an toàn -> không spawn, báo file `.resume.md` và lệnh `claude -p < "<file>"` để bạn tự chạy.
- Chưa kiểm chứng với Claude Code thật. Chỉ thử trên Windows.
- Handoff chứa nội dung dẫn xuất từ hội thoại (quyết định, ràng buộc, đường dẫn). KHÔNG commit lên repo công khai. Mặc định lưu ở thư mục toàn cục `~/.claude/session-handoff/` (ngoài repo, không lo commit nhầm). Nếu bạn đặt `handoffDir` tương đối trong `.claude/`, skill sẽ nhắc thêm vào `.gitignore` (không tự sửa); với `docs/handoff` bạn tự quyết việc ignore.

## Cài đặt

Windows, macOS, Linux (cùng lệnh; chỉ Windows đã thử):

```
claude plugin marketplace add <đường-dẫn-tới-thư-mục-này>
claude plugin install session-handoff@session-handoff-marketplace
```

Hoặc trong khung chat: `/plugin marketplace add <đường-dẫn>` rồi `/plugin install session-handoff@session-handoff-marketplace`. Cần Node >= 22.18 trong PATH (chạy TypeScript trực tiếp, không build). Kiểm tra manifest: `claude plugin validate <đường-dẫn>`.

## Cấu hình

Thứ tự ưu tiên: `<project>/.claude/session-handoff.json` > `~/.claude/session-handoff.json` > mặc định. Giá trị sai bị bỏ qua (dùng mặc định) và cảnh báo hiện trong output của hook; hook không bao giờ crash.

| Khoá | Mặc định | Ý nghĩa |
|---|---|---|
| `mode` | `remind` | `off` / `remind` / `auto` |
| `remindAt` | `70` | % ngữ cảnh để nhắc (phải < `autoAt`) |
| `autoAt` | `85` | % để chỉ thị Claude chạy `handoff` (mode `auto`) |
| `contextWindow` | `1000000` | Số token, hoặc bảng theo model: `{ "default": 1000000, "haiku": 200000 }` (khớp chuỗi con, dài nhất thắng) |
| `maxChain` | `3` | Số phiên tối đa trong một chuỗi nối tiếp (phiên gốc tính 1) |
| `continue` | `false` | Tự mở phiên mới (headless) sau handoff ở mode `auto` |
| `continueMode` | `headless` | `headless` (nền, không tương tác, có log) hoặc `terminal` (mở cửa sổ terminal tương tác). Thêm ở 0.1.2 |
| `handoffDir` | `~/.claude/session-handoff` | Nơi lưu handoff. `~`/tuyệt đối = toàn cục: lưu ở `<handoffDir>/<projectSlug>/` (ví dụ `node-apps-agentdeck`), `_shared.md` ở `<handoffDir>/<tên-repo-gốc>/`. Tương đối = tính từ gốc repo. Không có `..`, không phải thư mục hệ thống |
| `perSubmodule` | `false` | Chỉ với `handoffDir` tương đối: trong submodule ghi vào `<submodule>/<handoffDir>`; `_shared.md` ở repo gốc |
| `gitnexusIndex` | `off` | `auto`: chạy `gitnexus analyze` khi phát hiện user dùng GitNexus (có `.gitnexus/` hoặc lệnh trong PATH) |
| `language` | `auto` | Ngôn ngữ nội dung handoff: `auto` (theo user), `vi`, `en` |

Ví dụ của chủ repo: `{ "handoffDir": "docs/handoff", "perSubmodule": true, "mode": "auto" }`. Ghi đè một lần: `handoff.ts resolve --dir <đường dẫn>` (skill `handoff` tự truyền khi CLAUDE.md của repo chỉ định thư mục). Hợp đồng cấu hình đầy đủ: [docs/config.md](docs/config.md) và [schema/session-handoff.config.schema.json](schema/session-handoff.config.schema.json).

Lưu ý `contextWindow`: mặc định 1.000.000 cho mọi model. Model 200K cần đặt `contextWindow: 200000` (hoặc bảng theo model), nếu không % sẽ thấp hơn thực tế và ngưỡng đến muộn.

## An toàn

- `maxChain` giới hạn số phiên nối tiếp; bộ đếm (chainId + depth) truyền qua biến môi trường `SESSION_HANDOFF_CHAIN`. Vượt giới hạn -> dừng và nhắc bạn tiếp tục thủ công.
- Dừng nếu giữa hai handoff liên tiếp trong chuỗi, `git status` + HEAD không đổi (phiên mới không tạo thay đổi).
- Spawn dùng mảng tham số, `shell: false`; prompt là một phần tử argv.
- GitNexus: không chạy ở root nếu CLAUDE.md của root cấm index; chỉ index repo/submodule đang làm việc.

## Giả định chưa kiểm chứng

1. Stdin của hook có `session_id`, `transcript_path`, `cwd`, `hook_event_name`, `stop_hook_active`.
2. `${CLAUDE_PLUGIN_ROOT}` được mở rộng trong `hooks/hooks.json` (superpowers dùng cách này). Trong SKILL.md biến này có thể không mở rộng; skill đã có phương án đường dẫn tương đối và đường dẫn do hook đưa vào.
3. Output JSON `systemMessage`, `decision: "block"` + `reason`, `hookSpecificOutput.additionalContext` được xử lý như thiết kế.
4. Định dạng dòng transcript (đã đối chiếu tên khoá với một transcript thật trên máy dev, có thể đổi theo phiên bản).
5. `claude -p` đọc prompt từ STDIN: ĐÃ kiểm chứng bởi user (Windows, claude.exe). CHƯA kiểm chứng: `claude '<prompt>'` (prompt khởi đầu là đối số vị trí) ở chế độ tương tác của launcher; bộ mở terminal trên macOS/Linux; `gnome-terminal -- <launcher>`.
6. `handoff-status` lấy transcript mới nhất của thư mục hiện tại, có thể sai khi mở nhiều phiên.

## Phát triển

```
corepack pnpm install --ignore-workspace
corepack pnpm test         # node:test, offline
corepack pnpm typecheck
corepack pnpm validate     # cấu trúc plugin
```

Tiêu chí hoàn thành: [docs/design.md](docs/design.md). Cấu hình: [docs/config.md](docs/config.md). Bố cục: `.claude-plugin/`, `hooks/`, `skills/`, `scripts/` (+`lib/`), `test/`, `docs/`.

## English summary

A Claude Code plugin that watches context usage via Stop/UserPromptSubmit hooks (reading only numeric usage fields from the transcript tail). At `remindAt` it suggests `/compact` or `/clear` with a reason; in `auto` mode at `autoAt` it tells Claude to run the `handoff` skill (structured handoff file, `INDEX.md`, shared `_shared.md`, resume prompt) and optionally (`continue: true`) starts a headless `claude -p` session, bounded by `maxChain` and a no-change check. Hooks cannot type `/compact` or `/clear`. Handoffs contain conversation-derived content: keep them out of public repos. Install: `claude plugin marketplace add <path>` then `claude plugin install session-handoff@session-handoff-marketplace`. Tested on Windows only and not yet against a real Claude Code run; see "Giả định chưa kiểm chứng".

## License

Personal use only, all rights reserved (see LICENSE).
