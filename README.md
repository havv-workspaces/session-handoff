# session-handoff

Plugin Claude Code: theo dõi % ngữ cảnh của phiên, khi chạm ngưỡng thì lưu "bộ nhớ" (handoff) bằng skill chuyên dụng, đề xuất `/compact` hoặc `/clear` kèm lý do, sinh resume prompt cho phiên sau, và (chỉ khi bật) tự mở phiên mới làm tiếp.

> TRẠNG THÁI: mới chỉ kiểm thử bằng test tự động và chạy thử hook bằng stdin giả trên Windows. CHƯA chạy thử trong Claude Code thật; xem "Giả định chưa kiểm chứng".

## Cách hoạt động

- Hook `Stop` (và `UserPromptSubmit` dự phòng) chạy `scripts/hook.ts`: đọc đuôi transcript, tính `% = (input + cache_read + cache_creation) / contextWindow` của lần gọi assistant chính mới nhất. Chỉ đọc số liệu (`message.usage`, `model`, `timestamp`, `isSidechain`); không đọc, ghi hay log nội dung hội thoại.
- `mode: remind` (mặc định): chạm `remindAt` (70%) -> thông báo cho người dùng, gợi ý compact hay clear kèm lý do.
- `mode: auto`: chạm `autoAt` (85%) -> hook chỉ thị Claude chạy skill `handoff` ngay. Nếu `continue: true`, skill gọi `finish` để mở phiên mới bằng `claude -p`.
- Mỗi ngưỡng chỉ kích hoạt một lần mỗi phiên (trạng thái ở `~/.claude/session-handoff/state.json`, tự dọn mục cũ).
- Skills: `handoff` (lưu ngay, thủ công hoặc do hook chỉ thị), `handoff-status` (xem % hiện tại và cấu hình hiệu lực).

## Giới hạn quan trọng

- Hook KHÔNG thể tự gõ `/compact` hay `/clear`. "Tự clear" thực chất = lưu handoff rồi mở phiên mới và bỏ phiên cũ.
- Phiên mới mở bằng `claude -p` chạy headless: không tương tác, không hiện trong khung chat hiện tại, không hỏi quyền. Vì vậy `continue` mặc định `false`; khi tắt, plugin chỉ đưa resume prompt để bạn dán vào phiên mới.
- Trên Windows, chỉ spawn được `claude` dạng `.exe` (bản cài native). Nếu là shim `.cmd`/`.bat`, plugin từ chối spawn (tránh injection qua cmd.exe) và báo để bạn tiếp tục thủ công.
- Chưa kiểm chứng với Claude Code thật. Chỉ thử trên Windows.
- Handoff chứa nội dung dẫn xuất từ hội thoại (quyết định, ràng buộc, đường dẫn). KHÔNG commit lên repo công khai. Mặc định `.claude/handoff/`: skill sẽ nhắc bạn thêm vào `.gitignore` (không tự sửa). Chủ repo dùng `docs/handoff` cần tự quyết việc ignore.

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
| `contextWindow` | `200000` | Số token, hoặc bảng theo model: `{ "default": 200000, "opus": 1000000 }` (khớp chuỗi con, dài nhất thắng) |
| `maxChain` | `3` | Số phiên tối đa trong một chuỗi nối tiếp (phiên gốc tính 1) |
| `continue` | `false` | Tự mở phiên mới (headless) sau handoff ở mode `auto` |
| `handoffDir` | `.claude/handoff` | Thư mục handoff, tương đối, không có `..` |
| `perSubmodule` | `false` | Trong submodule: ghi vào `<submodule>/<handoffDir>`; `_shared.md` luôn ở thư mục handoff của repo gốc |
| `gitnexusIndex` | `off` | `auto`: chạy `gitnexus analyze` khi phát hiện user dùng GitNexus (có `.gitnexus/` hoặc lệnh trong PATH) |
| `language` | `auto` | Ngôn ngữ nội dung handoff: `auto` (theo user), `vi`, `en` |

Ví dụ của chủ repo: `{ "handoffDir": "docs/handoff", "perSubmodule": true, "mode": "auto" }`.

Lưu ý `contextWindow`: model ngữ cảnh 1M token cần khai báo bảng, nếu không % sẽ bị tính theo 200000 và vượt 100%.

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
5. `claude -p "<prompt>"` mở được phiên mới ở thư mục repo; chưa chạy thật. Biến môi trường được con của `claude` (Bash tool) thừa kế, cần cho bộ đếm chuỗi.
6. `handoff-status` lấy transcript mới nhất của thư mục hiện tại, có thể sai khi mở nhiều phiên.

## Phát triển

```
corepack pnpm install --ignore-workspace
corepack pnpm test         # node:test, offline
corepack pnpm typecheck
corepack pnpm validate     # cấu trúc plugin
```

Tiêu chí hoàn thành: [docs/design.md](docs/design.md). Bố cục: `.claude-plugin/`, `hooks/`, `skills/`, `scripts/` (+`lib/`), `test/`, `docs/`.

## English summary

A Claude Code plugin that watches context usage via Stop/UserPromptSubmit hooks (reading only numeric usage fields from the transcript tail). At `remindAt` it suggests `/compact` or `/clear` with a reason; in `auto` mode at `autoAt` it tells Claude to run the `handoff` skill (structured handoff file, `INDEX.md`, shared `_shared.md`, resume prompt) and optionally (`continue: true`) starts a headless `claude -p` session, bounded by `maxChain` and a no-change check. Hooks cannot type `/compact` or `/clear`. Handoffs contain conversation-derived content: keep them out of public repos. Install: `claude plugin marketplace add <path>` then `claude plugin install session-handoff@session-handoff-marketplace`. Tested on Windows only and not yet against a real Claude Code run; see "Giả định chưa kiểm chứng".

## License

Personal use only, all rights reserved (see LICENSE).
