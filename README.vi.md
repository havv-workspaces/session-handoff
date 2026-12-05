# session-handoff

[English](README.md) · Giấy phép MIT · bản 0.2.x (giai đoạn đầu)

Plugin Claude Code: theo dõi % ngữ cảnh của phiên, khi chạm ngưỡng thì lưu "bộ nhớ" (handoff) bằng skill chuyên dụng, đề xuất `/compact` hoặc `/clear` kèm lý do, sinh resume prompt cho phiên sau, và (chỉ khi bật) tự mở phiên mới làm tiếp. Có thêm lưới an toàn cơ học (snapshot) trước khi compact hoặc kết thúc phiên.

> Không liên kết với và không được Anthropic bảo trợ. TRẠNG THÁI: kiểm thử bằng test tự động (offline) và chạy thử hook bằng stdin giả trên Windows. Đã kiểm chứng thật bởi user: `claude -p` nhận prompt qua stdin (Windows, claude.exe). Phần còn lại CHƯA kiểm chứng trong Claude Code thật; xem "Giả định chưa kiểm chứng".

## Cách hoạt động

Tất cả hook chạy cùng một script Node cục bộ `dist/hook.js` (đóng gói sẵn từ `scripts/hook.ts`) (không gọi model, không cần mạng) và chỉ đọc số liệu của transcript: tính `% = (input + cache_read + cache_creation) / contextWindow` của lần gọi assistant chính mới nhất, đọc từ đuôi file (`message.usage`, `model`, `timestamp`, `isSidechain`). Không đọc, ghi hay log nội dung hội thoại.

| Hook | Việc làm |
|---|---|
| `Stop` | Sau mỗi lượt: kiểm ngưỡng. `remind`: `systemMessage` cho người dùng. `auto`: chặn Stop một lần với chỉ thị chạy skill `handoff` (bỏ qua khi `stop_hook_active`). |
| `UserPromptSubmit` | Đưa lời nhắc `remind` (từ Stop) vào ngữ cảnh Claude ở lượt kế tiếp qua `additionalContext`, để Claude chủ động đề xuất compact hay clear; cũng bắt ngưỡng nếu Stop không chạy. |
| `PostToolUse` | Bắt việc chạm ngưỡng GIỮA lượt dài (nhiều tool call). Có throttle: chỉ đọc transcript khi đã qua >= 5 giây và transcript lớn thêm >= 20 KB kể từ lần đọc trước (mốc lưu theo phiên). Chỉ inject `additionalContext` (không chặn được): `remind` nhắc đề xuất compact/clear; `auto` chỉ thị hoàn tất bước hiện tại rồi chạy skill `handoff`. |
| `PreCompact` | Trước khi compact (thủ công hoặc tự động): nếu chưa có handoff gần đây (< 30 phút) thì ghi snapshot cơ học và báo người dùng nên chạy `/session-handoff:handoff` trước nếu muốn giữ lý do/quyết định. Không chặn compact. |
| `SessionEnd` | Khi phiên kết thúc: ghi snapshot cơ học nếu chưa có handoff gần đây VÀ (% >= `remindAt` hoặc có thay đổi chưa commit). |

- Mỗi ngưỡng (`remindAt`, `autoAt`) chỉ kích hoạt MỘT lần mỗi phiên, dùng chung bộ nhớ giữa Stop, UserPromptSubmit và PostToolUse (trạng thái ở `~/.claude/session-handoff/state.json`, tự dọn mục cũ).
- `mode: off` tắt tất cả hook. `mode: remind` (mặc định): nhắc cả người dùng và Claude, không chặn. `mode: auto`: thêm chỉ thị chạy `handoff` tại `autoAt` (85%); nếu `continue: true` thì skill gọi `finish` để mở phiên mới.
- Skills: `handoff` (lưu ngay, thủ công hoặc do hook chỉ thị; ghi file handoff, `INDEX.md`, `_shared.md` và resume prompt), `handoff-status` (% hiện tại, cấu hình hiệu lực, log và snapshot mới nhất).

### Snapshot cơ học (PreCompact / SessionEnd)

File `session-<id>-<thời điểm>.snapshot.md` cạnh handoff, giữ tối đa 5 file mỗi phạm vi (xoá cái cũ nhất). Chỉ chứa dữ kiện: thời điểm, sự kiện (và lý do/trigger đã lọc), session id, đường dẫn transcript, cwd, nhánh git, HEAD, TÊN file đang thay đổi (tối đa 50, không có diff), % ngữ cảnh nếu tính được. Không có nội dung hội thoại, prompt hay giá trị biến môi trường; không có git thì vẫn ghi bản tối thiểu. CẢNH BÁO: snapshot cơ học KHÔNG thay thế handoff đầy đủ (không có quyết định, lý do, trạng thái công việc).

## Vệ sinh bộ nhớ (0.2.0)

Chi phí thật của handoff là TOKEN khi phiên sau nạp nó (một handoff ~15 KB ≈ 4.200 token; `_shared.md` ~3 KB ≈ 900 token), không phải dung lượng đĩa. Nguyên tắc: lưu trữ chứ không xoá; neo theo git trước, GitNexus chỉ là gợi ý.

- **Quyết định có cấu trúc**: mỗi quyết định là MỘT dòng ổn định, đọc được bằng mắt và parse được bằng CLI:
  `- D1 [active] 2026-12-04 | nội dung | why: lý do | supersedes: D0 | anchors: src/a.ts, src/b.ts | head: <git sha>`.
  Trạng thái `active|superseded|rejected`; quyết định đã bị thay/loại chỉ giữ một dòng ngắn (`superseded-by: D1`, không neo). Neo = các file làm cho quyết định đúng + `head` lúc lưu. `_shared.md` dùng cùng quy ước (id `S1...`, thêm `affects:`). Handoff cũ (văn xuôi) vẫn dùng được, chỉ là "chưa cấu trúc": không bị kiểm tra lỗi thời.
- **INDEX.md** có thêm cột Tags, Area, Anchors và trạng thái `in-progress|done|blocked|superseded|archived` (index cũ 4 cột vẫn đọc được và được chuyển dần). `handoff.js index --tags a,b --area x --status ...`.
- **Lúc lưu**, skill `handoff` đọc INDEX và chỉ các handoff liên quan (`related --tags --area --files`) để phát hiện quyết định bị thay, đánh dấu `superseded`, gập các mục đã xong thành một dòng và ghi neo cho quyết định mới. Không đọc toàn bộ handoff, không đọc `archive/`.
- `stale [--file F]`: với mỗi quyết định `active` có neo chạy `git diff --name-status <head>..HEAD -- <files>` (argv cố định, không shell) và báo "có thể lỗi thời" kèm danh sách file đã đổi/bị xoá; không có git/neo thì báo "không kiểm tra được". Khi `gitnexusIndex: auto` và phát hiện GitNexus, thêm gợi ý best-effort từ `gitnexus detect-changes --scope compare --base-ref <head>` (lỗi/timeout thì bỏ qua im lặng; chỉ mục có thể cũ). Phiên tiếp tục (resume prompt) được yêu cầu chạy `stale` trước, chỉ dựa vào `[active]` và xác minh lại điều bị gắn cờ.
- `budget` (và trong `status`): byte và token ƯỚC LƯỢNG (ký tự / 3,2) của từng handoff và `_shared.md`, cảnh báo khi vượt `maxHandoffTokens`.
- `prune [--confirm]`: MẶC ĐỊNH CHỈ LIỆT KÊ. Ứng viên lưu trữ: handoff `done` quá `archiveAfterDays`, handoff đã `superseded` hoàn toàn, file đi kèm (resume/launcher/log) của chúng, snapshot/log/resume/launcher cũ. Handoff vượt ngân sách chỉ được liệt kê để gập lại (không bị di chuyển). Chỉ với `--confirm` mới CHUYỂN vào `<handoffDir>/archive/` (đổi tên nếu trùng, cập nhật INDEX thành `archived`). KHÔNG có lệnh nào xoá file; muốn khôi phục thì chuyển file về.
- **Giới hạn**: quyết định về quy trình/chính sách không có neo nên không kiểm tra được; neo chỉ là gợi ý (quyết định có thể lỗi thời mà không file neo nào đổi); ước lượng token chỉ là xấp xỉ. Tất cả chạy cục bộ, không mạng, chỉ đọc file trong thư mục handoff (không đọc nội dung hội thoại).

## Nhiều phiên nối tiếp (`continue`)

- Resume prompt luôn được ghi ra `<handoffDir>/.../<slug>.resume.md`. `finish` cũng luôn ghi một launcher cạnh handoff, kể cả khi `continue` tắt, để bạn tự dùng.
- `continueMode: headless` (mặc định): chạy `claude -p` ngầm với argv cố định (`-p`), prompt đọc từ file `.resume.md` và đưa qua STDIN (không bao giờ nằm trong argv hay shell). Phiên ngầm KHÔNG tương tác: không hiện trong khung chat, không hỏi quyền. stdout+stderr được ghi vào `<slug>.next.log` (dòng đầu: thời điểm, chainId, depth, cwd, lệnh cố định; không có prompt hay biến môi trường; xoay vòng ở 5 MB thành `.log.1`; không ghi mã thoát).
- `continueMode: terminal`: mở cửa sổ terminal TƯƠNG TÁC chạy launcher `<slug>.continue.cmd` (Windows) / `.command` (macOS) / `.sh` (Linux). Launcher chứa lệnh cố định `claude` trong thư mục repo với một prompt khởi đầu ngắn trỏ tới `.resume.md`; các đường dẫn nhúng vào phải chỉ gồm ký tự an toàn (chữ, số, dấu cách, `_ . : \ / -`), nếu không thì không tạo/mở launcher. Bộ mở: Windows `cmd /c start`, macOS `open -a Terminal`, Linux lần lượt x-terminal-emulator, gnome-terminal, konsole, xterm. Không có bộ mở nào dùng được thì không spawn, báo đường dẫn launcher để bạn tự bấm đúp.
- Windows: `claude.exe` được spawn thẳng (`shell:false`). Shim `claude.cmd` chỉ chạy qua `shell:true` khi argv hoàn toàn là hằng số và đường dẫn tuyệt đối đã resolve chỉ có ký tự an toàn. Không resolve được an toàn thì không spawn, báo file `.resume.md` và lệnh `claude -p < "<file>"` để bạn tự chạy.
- An toàn: `maxChain` giới hạn số phiên trong chuỗi (bộ đếm chainId + depth qua biến môi trường `SESSION_HANDOFF_CHAIN`); vượt giới hạn thì dừng và nhắc bạn tiếp tục thủ công. Dừng nếu giữa hai handoff liên tiếp trong chuỗi `git status` + HEAD không đổi. `continue` mặc định `false`.

## Giới hạn quan trọng

- Hook KHÔNG thể tự gõ `/compact` hay `/clear`. "Tự clear" thực chất = lưu handoff rồi mở phiên mới và bỏ phiên cũ.
- Handoff, log phiên ngầm (`.next.log`), snapshot và launcher chứa dữ kiện dẫn xuất từ hội thoại hoặc đường dẫn: KHÔNG commit lên repo công khai. Mặc định lưu ở thư mục toàn cục `~/.claude/session-handoff/` (ngoài repo). Nếu bạn đặt `handoffDir` tương đối trong `.claude/`, skill sẽ nhắc thêm vào `.gitignore` (không tự sửa); với `docs/handoff` bạn tự quyết việc ignore.
- GitNexus (`gitnexusIndex: auto`): chỉ chạy khi phát hiện user dùng GitNexus, không chạy ở root nếu CLAUDE.md của root cấm index; chỉ index repo/submodule đang làm việc.
- Chưa kiểm chứng với Claude Code thật; chỉ thử trên Windows.
- Việc skill tuân thủ định dạng dòng quyết định, đánh dấu `superseded` và chỉ đọc các handoff liên quan phụ thuộc vào Claude làm đúng hướng dẫn; CLI chỉ đọc/kiểm tra, không ép.

## Cài đặt

Khuyến nghị: cài từ GitHub (cùng lệnh trên Windows, macOS, Linux):

```
claude plugin marketplace add https://github.com/havv-workspaces/session-handoff.git
claude plugin install session-handoff@session-handoff-marketplace
```

Cập nhật bản mới: `claude plugin update session-handoff@session-handoff-marketplace`. Hoặc trong khung chat: `/plugin marketplace add <nguồn>` rồi `/plugin install session-handoff@session-handoff-marketplace`.

Cài từ thư mục cục bộ (`claude plugin marketplace add <đường-dẫn>`): trên Windows có thể gặp lỗi EPERM khi sao chép nếu thư mục có `node_modules` (chỉ cần cho phát triển; plugin chạy không cần dependency). Xoá `node_modules` hoặc dùng bản clone sạch rồi cài lại. Cần Node >= 22.18 trong PATH (chạy TypeScript trực tiếp, không build). Kiểm tra manifest: `claude plugin validate <đường-dẫn>`.

## Cấu hình

Thứ tự ưu tiên: `<project>/.claude/session-handoff.json` > `~/.claude/session-handoff.json` > mặc định, nhưng file project không đáng tin: các khoá hành vi (`mode`, `remindAt`, `autoAt`, `contextWindow`, `continue`, `continueMode`, `maxChain`, `gitnexusIndex`) chỉ có hiệu lực ở file người dùng, và `handoffDir` của project phải là đường dẫn tương đối trong repo (xem docs/config.md). Giá trị sai bị bỏ qua (dùng mặc định) và cảnh báo hiện trong output của hook; hook không bao giờ crash. Khoá lạ được bỏ qua.

| Khoá | Mặc định | Ý nghĩa |
|---|---|---|
| `mode` | `remind` | `off` / `remind` / `auto` |
| `remindAt` | `70` | % ngữ cảnh để nhắc, (0,100], phải < `autoAt` |
| `autoAt` | `85` | % để chỉ thị Claude chạy `handoff` (mode `auto`) |
| `contextWindow` | `1000000` | Số token (>= 1000), hoặc bảng theo model: `{ "default": 1000000, "haiku": 200000 }` (khớp chuỗi con, dài nhất thắng) |
| `maxChain` | `3` | Số phiên tối đa trong một chuỗi nối tiếp, 1..20 (phiên gốc tính 1) |
| `continue` | `false` | Tự mở phiên mới sau handoff ở mode `auto` |
| `continueMode` | `headless` | `headless` (nền, không tương tác, có log) hoặc `terminal` (cửa sổ terminal tương tác). Thêm ở 0.1.2 |
| `handoffDir` | `~/.claude/session-handoff` | Nơi lưu. `~`/tuyệt đối = toàn cục: `<handoffDir>/<projectSlug>/` (ví dụ `node-apps-agentdeck`), `_shared.md` ở `<handoffDir>/<tên-repo-gốc>/`. Tương đối = tính từ gốc repo. Không có `..`, không phải thư mục hệ thống |
| `perSubmodule` | `false` | Chỉ với `handoffDir` tương đối: trong submodule ghi vào `<submodule>/<handoffDir>`; `_shared.md` ở repo gốc |
| `archiveAfterDays` | `30` | Số nguyên 1..3650: `prune` liệt kê handoff `done` quá số ngày này (và snapshot/log/resume/launcher cũ) làm ứng viên lưu trữ. Thêm ở 0.2.0 |
| `maxHandoffTokens` | `3000` | Số nguyên 500..50000: ngân sách token (ước lượng ký tự/3,2) cho một handoff; `budget`/`prune` cảnh báo khi vượt. Thêm ở 0.2.0 |
| `gitnexusIndex` | `off` | `auto`: chạy `gitnexus analyze` khi phát hiện user dùng GitNexus (có `.gitnexus/` hoặc lệnh trong PATH) |
| `language` | `auto` | Ngôn ngữ nội dung handoff: `auto` (theo user), `vi`, `en` |

Ví dụ của chủ repo: `{ "handoffDir": "docs/handoff", "perSubmodule": true, "mode": "auto" }`. Ví dụ dùng mặc định toàn cục cho model 200K: `{ "contextWindow": 200000 }`. Ghi đè thư mục một lần: `handoff.ts resolve --dir <đường dẫn>` (skill `handoff` tự truyền khi CLAUDE.md của repo chỉ định thư mục). Hợp đồng cấu hình đầy đủ: [docs/config.md](docs/config.md) và [schema/session-handoff.config.schema.json](schema/session-handoff.config.schema.json).

Lưu ý `contextWindow`: mặc định 1.000.000 cho mọi model. Model 200K cần đặt `contextWindow: 200000` (hoặc bảng theo model), nếu không % sẽ thấp hơn thực tế và ngưỡng đến muộn.

## Phát hành

`.github/workflows/version-bump.yml` nâng patch trên `dev` một lần cho mỗi chu kỳ phát hành (cập nhật đồng thời `package.json`, `plugin.json`, `marketplace.json`); `.github/workflows/release.yml` mỗi ngày tạo GitHub Release nếu version trên `main` chưa có tag.

## Giả định chưa kiểm chứng

1. Stdin của hook có `session_id`, `transcript_path`, `cwd`, `hook_event_name`, `stop_hook_active`; PreCompact có `trigger`, SessionEnd có `reason`.
2. `${CLAUDE_PLUGIN_ROOT}` được mở rộng trong `hooks/hooks.json` (superpowers dùng cách này). Trong SKILL.md biến này có thể không mở rộng; skill có phương án đường dẫn tương đối và đường dẫn do hook đưa vào.
3. Output JSON `systemMessage`, `decision: "block"` + `reason`, `hookSpecificOutput.additionalContext` được xử lý như thiết kế. Đặc biệt: PostToolUse hỗ trợ `additionalContext` trong bản Claude Code của user; PreCompact hiển thị được `systemMessage`; hook SessionEnd/PreCompact chạy với timeout khai báo.
4. Định dạng dòng transcript (đã đối chiếu tên khoá với một transcript thật trên máy dev, có thể đổi theo phiên bản).
5. ĐÃ kiểm chứng bởi user: `claude -p` đọc prompt từ STDIN (Windows, claude.exe). CHƯA: `claude '<prompt>'` (prompt khởi đầu là đối số vị trí) ở chế độ tương tác của launcher; bộ mở terminal trên macOS/Linux (`open -a Terminal`, `gnome-terminal -- <launcher>`...); `claude.cmd` qua `shell:true`.
6. Biến môi trường `SESSION_HANDOFF_CHAIN` được các tiến trình con của `claude` (Bash tool) thừa kế.
7. `gitnexus detect-changes --scope compare --base-ref <sha>` đúng cú pháp CLI GitNexus thật (best-effort, có test mock); `git diff --name-status <sha>..HEAD` chạy trên máy macOS/Linux.
8. `handoff-status` lấy transcript mới nhất của thư mục hiện tại, có thể sai khi mở nhiều phiên.

## Phát triển

```
corepack pnpm install --ignore-workspace
corepack pnpm test         # node:test, offline, tự dọn thư mục tạm và không đụng ~/.claude thật
corepack pnpm typecheck
corepack pnpm validate     # cấu trúc plugin
corepack pnpm build        # đóng gói scripts/*.ts -> dist/*.js (esbuild)
```

Tiêu chí hoàn thành: [docs/design.md](docs/design.md). Cấu hình: [docs/config.md](docs/config.md). Bố cục: `.claude-plugin/`, `hooks/`, `skills/`, `scripts/` (nguồn TypeScript, +`lib/`), `dist/` (JS đóng gói sẵn, commit), `schema/`, `test/`, `docs/`.

**Khi sửa mã:** chỉ sửa `.ts` trong `scripts/`, rồi chạy `corepack pnpm build` và commit cả `dist/` (hook và skill chạy `dist/*.js`; bản cài từ marketplace không có bước build lẫn node_modules). Test `dist/ is up to date` sẽ fail nếu dist lệch nguồn. Lý do dùng bản đóng gói: Node phải strip type của `.ts` mỗi lần (~100 ms, ~72 MB mỗi hook, mà PostToolUse chạy sau mỗi tool call); bản `dist` ~43-60 ms, ~51-59 MB (số đo ở docs/design.md).

## English summary

A Claude Code plugin that watches context usage through local Node hooks (Stop, UserPromptSubmit, PostToolUse with throttling, PreCompact, SessionEnd), reading only numeric usage fields from the transcript tail. At `remindAt` it tells the user and Claude to consider `/compact` or `/clear` with a reason; in `auto` mode at `autoAt` it tells Claude to run the `handoff` skill (structured handoff file, `INDEX.md`, shared `_shared.md`, resume prompt) and optionally (`continue: true`) starts the next session either headless (`claude -p`, prompt via stdin, output in `<slug>.next.log`) or in an interactive terminal via a fixed launcher script (`continueMode: terminal`), bounded by `maxChain` and a no-change check. PreCompact/SessionEnd write a facts-only snapshot when no recent handoff exists (not a substitute for a handoff). Hooks cannot type `/compact` or `/clear`. Handoffs, logs and snapshots contain conversation-derived data: keep them out of public repos. Install: `claude plugin marketplace add https://github.com/havv-workspaces/session-handoff.git`, then `claude plugin install session-handoff@session-handoff-marketplace` (installing from a local folder containing `node_modules` may fail with EPERM on Windows). Since 0.2.0 it also keeps memory lean: decisions are one-line entries with status and git anchors (files + HEAD), INDEX.md has tags/area/status, `stale` flags decisions whose anchor files changed (git first, GitNexus only as a hint), `budget` estimates tokens (characters / 3.2), and `prune` lists archive candidates (dry run by default; `--confirm` only moves files to `archive/`, nothing is ever deleted). Only the stdin behavior of `claude -p` on Windows has been verified against a real Claude Code; see "Giả định chưa kiểm chứng".

## License

[MIT](LICENSE) © 2026 Vu Van Ha
