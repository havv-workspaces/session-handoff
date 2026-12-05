# session-handoff

[English](README.md) · Giấy phép MIT · phiên bản 0.2.x (giai đoạn đầu)

Plugin [Claude Code](https://claude.com/claude-code) theo dõi mức đầy của context window, khi chạm ngưỡng thì lưu **handoff** (bộ nhớ phiên có cấu trúc) bằng một skill chuyên dụng, đề xuất `/compact` hoặc `/clear` kèm lý do, sinh resume prompt cho phiên sau và, chỉ khi bạn bật, có thể tự mở phiên kế tiếp. Một snapshot cơ học được ghi làm lưới an toàn trước khi compact hoặc khi phiên kết thúc.

> Không liên kết với và không được Anthropic bảo trợ. Trạng thái: đã kiểm thử bằng bộ test offline và bằng cách chạy hook với stdin giả trên Windows. Chỉ một hành vi được kiểm chứng với Claude Code thật (`claude -p` đọc prompt từ stdin, Windows, `claude.exe`); phần còn lại xem [Chưa kiểm chứng](#chưa-kiểm-chứng).

## Cách hoạt động

Mọi hook chạy cùng một script Node cục bộ (`dist/hook.js`, đóng gói sẵn từ `scripts/hook.ts`), được chạy theo dạng exec (`"command": "node"` kèm `args`, không qua shell) để tránh chi phí khởi động Git Bash của dạng shell trên Windows. Script không gọi model và không cần mạng. Nó chỉ đọc các trường số ở đuôi transcript (`message.usage`, `model`, `timestamp`, `isSidechain`) và tính `% = (input + cache_read + cache_creation) / contextWindow` cho lần gọi assistant chính mới nhất. Nó không đọc, ghi hay log nội dung hội thoại.

| Hook | Việc làm |
|---|---|
| `Stop` | Sau mỗi lượt: kiểm tra ngưỡng. `remind`: `systemMessage` cho người dùng. `auto`: chặn Stop một lần với chỉ thị chạy skill `handoff` (bỏ qua khi `stop_hook_active`). |
| `UserPromptSubmit` | Đưa lời nhắc đang chờ vào ngữ cảnh của Claude ở lượt kế tiếp (`additionalContext`) để chính Claude đề xuất compact hoặc clear; cũng bắt ngưỡng nếu Stop không chạy. |
| `PostToolUse` | Bắt việc chạm ngưỡng giữa một lượt dài. Có throttle: chỉ đọc transcript khi đã qua ít nhất 5 s và transcript lớn thêm ít nhất 20 KB kể từ lần đọc trước. Chỉ inject được `additionalContext` (không chặn được). |
| `PreCompact` | Trước khi compact (thủ công hoặc tự động): nếu chưa có handoff gần đây (< 30 phút) thì ghi snapshot cơ học và gợi ý chạy `/session-handoff:handoff` trước nếu muốn giữ lý do và quyết định. Không bao giờ chặn compact. |
| `SessionEnd` | Khi phiên kết thúc: ghi snapshot nếu chưa có handoff gần đây VÀ (ngữ cảnh >= `remindAt` hoặc có thay đổi chưa commit). |

- Mỗi ngưỡng (`remindAt`, `autoAt`) chỉ kích hoạt MỘT lần mỗi phiên (trạng thái ở `~/.claude/session-handoff/state.json`, mục cũ được dọn).
- `mode: off` tắt mọi hook. `mode: remind` (mặc định) nhắc cả bạn và Claude, không chặn. `mode: auto` còn chỉ thị Claude chạy `handoff` tại `autoAt` (85%); với `continue: true`, skill gọi `finish` để mở phiên kế tiếp.
- Skills: `handoff` (lưu ngay, thủ công hoặc khi hook chỉ thị Claude; ghi file handoff, `INDEX.md`, `_shared.md` và resume prompt) và `handoff-status` (% hiện tại, cấu hình hiệu lực, log và snapshot mới nhất).

### Snapshot cơ học (PreCompact / SessionEnd)

`session-<id>-<thời điểm>.snapshot.md` cạnh handoff, tối đa 5 file mỗi phạm vi (file cũ nhất bị xoá). Chỉ chứa dữ kiện: thời điểm, sự kiện (và trigger/lý do đã lọc), session id, đường dẫn transcript, cwd, nhánh git, HEAD, tên các file đã thay đổi (tối đa 50, không có diff), % ngữ cảnh nếu tính được. Không có nội dung hội thoại, prompt hay giá trị biến môi trường. Snapshot không thay thế handoff thật (không có quyết định, lý do hay trạng thái công việc).

## Vệ sinh bộ nhớ (0.2.0)

Chi phí thật của handoff là số token phiên sau tốn để nạp nó (một handoff 15 KB khoảng 4.700 token ước lượng), không phải dung lượng đĩa. Nguyên tắc: lưu trữ chứ không xoá; neo vào git trước, GitNexus chỉ là gợi ý.

- **Quyết định có cấu trúc:** mỗi quyết định là MỘT dòng ổn định, đọc được bằng mắt và parse được bằng CLI:
  `- D1 [active] 2026-12-04 | text | why: reason | supersedes: D0 | anchors: src/a.ts, src/b.ts | head: <git sha>`.
  Trạng thái là `active`, `superseded` hoặc `rejected`; quyết định đã bị thay hoặc bị loại giữ một dòng ngắn (`superseded-by: D1`, không neo). Neo là các file làm cho quyết định đúng cộng với `head` lúc lưu. `_shared.md` dùng cùng quy ước (id `S1...`, thêm `affects:`). Handoff dạng văn xuôi cũ vẫn dùng được; chúng chỉ là "chưa cấu trúc" và không bị kiểm tra lỗi thời.
- **INDEX.md** có các cột Tags, Area và Anchors, trạng thái `in-progress|done|blocked|superseded|archived` (index cũ 4 cột vẫn đọc được và được chuyển dần).
- **Khi lưu,** skill `handoff` đọc INDEX và chỉ các handoff liên quan (`related --tags --area --files`) để phát hiện quyết định bị thay, đánh dấu chúng, gộp các mục đã xong thành một dòng và ghi neo cho quyết định mới. Nó không đọc mọi handoff và không đọc `archive/`.
- `stale [--file F]`: với mỗi quyết định `active` có neo, chạy `git diff --name-status <head>..HEAD -- <files>` (argv cố định, không shell) và báo "may be stale" kèm các file đã đổi hoặc bị xoá; không có git hoặc neo thì báo "cannot check". Với `gitnexusIndex: auto` và GitNexus được phát hiện, thêm một gợi ý best-effort. Phiên được tiếp tục sẽ được yêu cầu chạy `stale` trước và chỉ tin các mục `[active]` sau khi kiểm lại những gì bị gắn cờ.
- `budget` (cũng có trong `status`): số byte và token ước lượng (ký tự / 3,2) của từng handoff và của `_shared.md`, cảnh báo khi vượt `maxHandoffTokens`.
- `prune [--confirm]`: mặc định chỉ chạy thử (dry run). Ứng viên lưu trữ là handoff `done` cũ hơn `archiveAfterDays`, handoff đã bị thay hoàn toàn, các file đi kèm (resume/launcher/log) và snapshot/log cũ. Chỉ với `--confirm` chúng mới được chuyển vào `<handoffDir>/archive/` (đổi tên nếu trùng, INDEX đánh dấu `archived`). Không lệnh nào xoá file; muốn khôi phục thì chuyển file về.
- **Giới hạn:** quyết định về quy trình hay chính sách không có neo nên không kiểm tra được; neo chỉ là gợi ý (quyết định có thể lỗi thời mà không file neo nào đổi); ước lượng token chỉ là xấp xỉ. Mọi thứ chạy cục bộ, offline, và chỉ đọc file trong thư mục handoff (không bao giờ đọc nội dung hội thoại).

## Tiếp tục trong phiên mới (`continue`)

- Resume prompt luôn được ghi ra `<handoffDir>/.../<slug>.resume.md`. `finish` cũng luôn ghi một launcher cạnh handoff, kể cả khi `continue` tắt, để bạn tự dùng.
- `continueMode: headless` (mặc định): chạy `claude -p` ngầm với argv cố định (`-p`); prompt đọc từ file `.resume.md` và đưa qua STDIN (không bao giờ nằm trong argv hay shell). Phiên headless không tương tác: không hiện trong khung chat và không thể hỏi quyền. stdout+stderr ghi vào `<slug>.next.log` (dòng đầu: thời điểm, chainId, depth, cwd, lệnh cố định; không có prompt hay biến môi trường; xoay vòng ở 5 MB thành `.log.1`).
- `continueMode: terminal`: mở cửa sổ terminal tương tác chạy launcher `<slug>.continue.cmd` trên Windows, `.command` trên macOS, `.sh` trên Linux. Launcher chạy lệnh `claude` cố định trong thư mục repo với một prompt khởi đầu ngắn trỏ tới `.resume.md`. Các đường dẫn nhúng chỉ được chứa ký tự an toàn (chữ, số, dấu cách, `_ . : \ / -`); nếu không thì launcher không được tạo hay mở. Trên Windows launcher gọi `claude` bằng đường dẫn tuyệt đối (resolve từ các mục `PATH` tuyệt đối nằm ngoài repo, nên repo không thể tự cung cấp `claude.cmd`) và đặt `NoDefaultCurrentDirectoryInExePath=1`; nếu không resolve được `claude` theo cách này thì không tạo launcher. Bộ mở: Windows `cmd /c start`, macOS `open -a Terminal`, Linux lần lượt x-terminal-emulator, gnome-terminal, konsole, xterm. Không bộ mở nào dùng được thì không spawn gì và đường dẫn launcher được báo để bạn tự bấm đúp.
- Windows: `claude.exe` được spawn trực tiếp (`shell:false`). Shim `claude.cmd` chỉ chạy qua `shell:true` khi argv hoàn toàn là hằng số và đường dẫn tuyệt đối đã resolve chỉ có ký tự an toàn. Không resolve được an toàn thì không spawn gì, file `.resume.md` và lệnh `claude -p < "<file>"` được báo để bạn tự chạy.
- An toàn: `maxChain` giới hạn số phiên trong chuỗi (chainId + bộ đếm depth trong biến môi trường `SESSION_HANDOFF_CHAIN`); vượt giới hạn thì chuỗi dừng và nhắc bạn tiếp tục thủ công. Chuỗi cũng dừng nếu `git status` + HEAD không đổi giữa hai handoff liên tiếp. `continue` mặc định là `false`.

## Giới hạn quan trọng

- Hook KHÔNG thể tự gõ `/compact` hay `/clear`. "Auto clear" thực chất là: lưu handoff, mở phiên mới và bỏ phiên cũ.
- Handoff, log headless (`.next.log`), snapshot và launcher chứa dữ liệu dẫn xuất từ hội thoại hoặc đường dẫn cục bộ: không commit chúng lên repo công khai. Mặc định chúng nằm ở thư mục toàn cục `~/.claude/session-handoff/` (ngoài mọi repo). Nếu bạn đặt `handoffDir` tương đối dưới `.claude/`, skill nhắc bạn thêm vào `.gitignore` (nó không tự sửa); với `docs/handoff` thì do bạn quyết định.
- GitNexus (`gitnexusIndex: auto`): chỉ chạy khi phát hiện người dùng dùng GitNexus, và chỉ index repo/submodule đang làm việc.
- Việc skill có tuân theo định dạng dòng quyết định, đánh dấu `superseded` và chỉ đọc các handoff liên quan hay không phụ thuộc vào việc Claude làm theo hướng dẫn; CLI chỉ đọc và kiểm tra, không ép buộc.

## Cài đặt

Cần Claude Code và Node >= 22.18 trong `PATH` (plugin chạy JavaScript đóng gói sẵn; không có bước build). Git là tuỳ chọn nhưng được dùng cho snapshot, kiểm tra lỗi thời và an toàn chuỗi. Lệnh giống nhau trên Windows, macOS và Linux:

```
claude plugin marketplace add https://github.com/havv-workspaces/session-handoff.git
claude plugin install session-handoff@session-handoff-marketplace
```

Để theo nhánh `dev` thay vì nhánh mặc định, thêm ref vào nguồn: `https://github.com/havv-workspaces/session-handoff.git#dev`.

Cập nhật: `claude plugin update session-handoff@session-handoff-marketplace`. Hoặc trong khung chat: `/plugin marketplace add <nguồn>` rồi `/plugin install session-handoff@session-handoff-marketplace`. Cài từ thư mục cục bộ (`claude plugin marketplace add <đường-dẫn>`) có thể lỗi EPERM khi sao chép trên Windows nếu thư mục chứa `node_modules` (chỉ cần cho phát triển); hãy xoá nó hoặc dùng bản clone sạch. Kiểm tra manifest bằng `claude plugin validate <đường-dẫn>`.

## Cấu hình

Thứ tự ưu tiên: `<project>/.claude/session-handoff.json` > `~/.claude/session-handoff.json` > mặc định, với một ngoại lệ: file project không đáng tin (xem [Bảo mật](#bảo-mật)). Tám khoá `mode`, `remindAt`, `autoAt`, `contextWindow`, `continue`, `continueMode`, `maxChain` và `gitnexusIndex` chỉ có hiệu lực trong `~/.claude/session-handoff.json`, còn trong file project chúng bị bỏ qua (kèm cảnh báo). Giá trị sai bị bỏ qua (dùng mặc định) và cảnh báo hiện trong output của hook; hook không bao giờ crash. Khoá lạ bị bỏ qua.

| Khoá | Mặc định | Ý nghĩa |
|---|---|---|
| `mode` | `remind` | `off` / `remind` / `auto` |
| `remindAt` | `70` | % ngữ cảnh kích hoạt lời nhắc, (0,100], phải < `autoAt` |
| `autoAt` | `85` | % tại đó Claude được chỉ thị chạy `handoff` (mode `auto`) |
| `contextWindow` | `1000000` | số token (>= 1000), hoặc bảng theo model `{ "default": 1000000, "haiku": 200000 }` (khớp chuỗi con, dài nhất thắng) |
| `maxChain` | `3` | số phiên tối đa trong một chuỗi nối tiếp, 1..20 (phiên gốc tính là 1) |
| `continue` | `false` | tự mở phiên kế tiếp sau handoff ở mode `auto` |
| `continueMode` | `headless` | `headless` (nền, không tương tác, có log) hoặc `terminal` (cửa sổ tương tác) |
| `handoffDir` | `~/.claude/session-handoff` | nơi lưu handoff. `~`/tuyệt đối = toàn cục: `<handoffDir>/<projectSlug>/`, với `_shared.md` ở `<handoffDir>/<tên-repo-gốc>/`; chỉ được đặt trong file người dùng và không được ở vị trí nhạy cảm (xem [Bảo mật](#bảo-mật)). Tương đối = tính từ gốc repo; là dạng duy nhất có hiệu lực trong file project. Không có `..`, không phải thư mục hệ thống |
| `perSubmodule` | `false` | chỉ với `handoffDir` tương đối: trong submodule ghi vào `<submodule>/<handoffDir>`; `_shared.md` vẫn ở repo gốc |
| `archiveAfterDays` | `30` | số nguyên 1..3650: `prune` liệt kê handoff `done` cũ hơn mức này (và snapshot/log/resume/launcher cũ) làm ứng viên lưu trữ |
| `maxHandoffTokens` | `3000` | số nguyên 500..50000: ngân sách token ước lượng cho một handoff; `budget`/`prune` cảnh báo khi vượt |
| `gitnexusIndex` | `off` | `auto`: chạy `gitnexus analyze` khi phát hiện GitNexus (thư mục `.gitnexus/` hoặc lệnh trong PATH) |
| `language` | `auto` | ngôn ngữ nội dung handoff: `auto` (theo người dùng), `vi`, `en` |

Lưu ý về `contextWindow`: mặc định là 1.000.000 cho mọi model. Model 200K cần `contextWindow: 200000` (hoặc bảng theo model), nếu không % sẽ thấp hơn thực tế và ngưỡng đến muộn. Hợp đồng đầy đủ: [docs/config.md](docs/config.md) và [schema/session-handoff.config.schema.json](schema/session-handoff.config.schema.json).

## Bảo mật

- **Cấu hình project không đáng tin.** `<repo>/.claude/session-handoff.json` có thể đến từ một repo được clone. Tám khoá hành vi liệt kê ở mục [Cấu hình](#cấu-hình) chỉ có hiệu lực từ `~/.claude/session-handoff.json`; trong file project chúng bị bỏ qua và báo bằng cảnh báo. Các khoá project được phép đặt: `handoffDir`, `perSubmodule`, `language`, `archiveAfterDays`, `maxHandoffTokens`.
- **`handoffDir` được kiểm tra đường dẫn.** Trong file project nó phải tương đối và nằm trong repo (không `..`, không đường dẫn tuyệt đối, không `~`, không `.git`, không symlink hay junction đi ra ngoài repo). Trong file người dùng (và `--dir`) cho phép `~` và đường dẫn tuyệt đối, nhưng không được là `~/.claude/{commands,skills,agents,hooks,plugins}`, `~/.claude/settings*.json`, `~/.ssh`, `~/.config`, `~/.aws`, `~/.gnupg` (cũng dưới `CLAUDE_CONFIG_DIR`), hay thư mục hệ thống.
- **Không có văn bản sinh ra nào đi vào shell hay argv.** Phiên headless nhận prompt qua stdin; launcher terminal chỉ chứa lệnh cố định và một đường dẫn đã kiểm tra. Launcher Windows resolve `claude` bằng đường dẫn tuyệt đối.
- **Nội dung handoff là dữ liệu, không phải chỉ thị.** Handoff, `_shared.md`, resume prompt và log có thể chứa văn bản dẫn xuất từ hội thoại của bạn. Hãy xem lại trước khi commit hay chia sẻ. Plugin không quét bí mật (secret).
- Văn bản cảnh báo hiển thị cho model được làm sạch (bỏ ký tự điều khiển, giới hạn độ dài).

Chi tiết: [docs/config.md](docs/config.md).

## Chưa kiểm chứng

1. Stdin của hook có `session_id`, `transcript_path`, `cwd`, `hook_event_name`, `stop_hook_active`; PreCompact có `trigger`, SessionEnd có `reason`.
2. `${CLAUDE_PLUGIN_ROOT}` được mở rộng trong `hooks/hooks.json`. Trong SKILL.md có thể không; skill có phương án đường dẫn tương đối và đường dẫn do hook cung cấp.
3. Các output JSON `systemMessage`, `decision: "block"` + `reason`, `hookSpecificOutput.additionalContext` được xử lý như thiết kế (gồm `additionalContext` cho PostToolUse và `systemMessage` cho PreCompact).
4. Định dạng dòng transcript (tên khoá được đối chiếu với một transcript thật; có thể đổi giữa các phiên bản).
5. ĐÃ kiểm chứng: `claude -p` đọc prompt từ STDIN (Windows, `claude.exe`). CHƯA kiểm chứng: `claude '<prompt>'` (prompt khởi đầu dạng đối số vị trí) ở chế độ tương tác của launcher; các bộ mở terminal trên macOS/Linux; `claude.cmd` qua `shell:true`.
6. Biến môi trường `SESSION_HANDOFF_CHAIN` được các tiến trình con của `claude` (Bash tool) thừa kế.
7. `gitnexus detect-changes --scope compare --base-ref <sha>` là cú pháp đúng của CLI GitNexus thật (best-effort, có test mock); `git diff --name-status <sha>..HEAD` trên macOS/Linux.
8. `handoff-status` lấy transcript mới nhất của thư mục hiện tại, có thể sai khi mở nhiều phiên.
9. Cài với ref `#dev` thêm vào nguồn marketplace (cú pháp ref chưa được thử ở đây).

Mọi thứ mới chỉ được thử trên Windows.

## Phát triển

```
corepack pnpm install --ignore-workspace
corepack pnpm test         # node:test, offline, tự dọn thư mục tạm, không bao giờ đụng ~/.claude thật
corepack pnpm typecheck
corepack pnpm validate     # cấu trúc plugin
corepack pnpm build        # đóng gói scripts/*.ts -> dist/*.js (esbuild)
```

Bố cục: `.claude-plugin/`, `hooks/`, `skills/`, `scripts/` (nguồn TypeScript + `lib/`), `dist/` (JS đóng gói sẵn, được commit), `schema/`, `test/`, `docs/`. Thiết kế và tiêu chí hoàn thành: [docs/design.md](docs/design.md).

**Khi sửa mã:** chỉ sửa các file `.ts` trong `scripts/`, rồi chạy `corepack pnpm build` và commit cả `dist/` (hook và skill chạy `dist/*.js`; bản cài từ marketplace không có bước build và không có `node_modules`). Test `dist/ is up to date` fail nếu dist lệch nguồn. Dùng bản đóng gói vì nếu không Node phải strip type của `.ts` ở mỗi lần gọi (~100 ms, ~72 MB mỗi hook, và PostToolUse chạy sau mỗi tool call); bản đóng gói mất ~43-60 ms, ~51-59 MB (số đo ở docs/design.md).

Phát hành: `.github/workflows/version-bump.yml` nâng patch trên `dev` một lần mỗi chu kỳ phát hành (cập nhật đồng thời `package.json`, `plugin.json` và `marketplace.json`); `.github/workflows/release.yml` tạo GitHub Release mỗi ngày một lần khi version trên `main` chưa có tag.

## Giấy phép

[MIT](LICENSE) © 2026 Vu Van Ha
