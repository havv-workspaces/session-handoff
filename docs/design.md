# Design — tiêu chí hoàn thành (định nghĩa TRƯỚC khi code)

## Mục tiêu

Khi % ngữ cảnh của một phiên Claude Code chạm ngưỡng người dùng đặt: lưu "bộ nhớ" bằng skill `handoff`, đề xuất compact hoặc clear (kèm lý do), sinh resume prompt cho phiên sau, và (chỉ khi user bật) tự mở phiên mới làm tiếp.

## Kiến trúc

```
hooks/hooks.json        Stop, UserPromptSubmit, PostToolUse, PreCompact, SessionEnd -> `node dist/hook.js` ở dạng exec (`command` + `args`, không qua shell; bản đóng gói của scripts/hook.ts)
scripts/hook.ts         đọc stdin JSON, tính %, quyết định, in JSON ra stdout
scripts/handoff.ts      CLI cho skill: resolve | index | status | gitnexus | finish
scripts/lib/            config, usage (đọc đuôi transcript), state, paths, gitnexus, indexmd, chain/spawn
skills/handoff          lưu handoff (thủ công hoặc do hook chỉ thị)
skills/handoff-status   xem % hiện tại + cấu hình hiệu lực
```

Hai chế độ (`mode`): `off`; `remind` (mặc định; chạm `remindAt` -> nhắc + gợi ý compact/clear); `auto` (chạm `autoAt` -> chỉ thị Claude chạy skill `handoff`, rồi nếu `continue: true` mở phiên mới).

Giới hạn bản chất: hook KHÔNG thể tự gõ `/compact` hay `/clear`. "Tự clear" = lưu handoff + mở phiên mới (`claude -p`) và bỏ phiên cũ. Phiên mới chạy headless, không tương tác -> `continue` mặc định `false`.

## Quyết định

| Vấn đề | Chọn | Lý do / loại bỏ |
|---|---|---|
| Sự kiện hook | `Stop` (chính) + `UserPromptSubmit` (dự phòng) | Stop chạy sau mỗi lượt, transcript đã có usage mới. UserPromptSubmit bắt trường hợp Stop không chạy (ngắt) và đưa gợi ý thẳng vào ngữ cảnh Claude. Cả hai dùng chung trạng thái "đã nhắc" nên mỗi ngưỡng chỉ bắn một lần. |
| Đầu ra remind | Stop: `systemMessage` (người dùng thấy). UPS: `additionalContext` (Claude thấy) | Không chặn lượt. |
| Đầu ra auto | Stop: `{"decision":"block","reason":...}` bắt Claude chạy tiếp skill `handoff`; UPS: `additionalContext` | Là cơ chế chuẩn để hook ép Claude làm thêm. Bỏ qua khi `stop_hook_active` để không vòng lặp. |
| Đo % | (input + cache_read + cache_creation) của dòng assistant chính mới nhất (bỏ `isSidechain`) / contextWindow | Theo yêu cầu. contextWindow là số hoặc bảng `{ "<chuỗi con của model>": n, "default": n }`. |
| Đọc transcript | Đọc đuôi 256 KiB, tăng gấp đôi tới 16 MiB nếu chưa thấy usage | File tới hàng chục MB. |
| Trạng thái | `~/.claude/session-handoff/state.json` (đổi bằng env `SESSION_HANDOFF_STATE_DIR`) | Ngoài repo, không bị commit. Dọn mục > 14 ngày, tối đa 200 phiên. |
| Spawn | argv cố định `['-p']`; prompt đọc từ `<slug>.resume.md`, ghi vào stdin; `shell:true` chỉ cho `claude.cmd` đã resolve + đường dẫn an toàn | Prompt không bao giờ đi qua argv/shell. Không resolve được -> không spawn, báo lệnh thủ công. |
| Remind | Stop: `systemMessage` + lưu `pending`; UserPromptSubmit kế tiếp đưa `additionalContext` cho Claude, một lần | Claude chủ động đề xuất, không chặn Stop. |
| contextWindow | mặc định 1000000 | User chọn; model 200K phải đặt 200000. |
| Log + terminal | headless ghi fd append vào `<slug>.next.log` (không bọc launcher Node nên không có mã thoát); terminal mode dùng launcher cố định + bộ mở OS | Đơn giản và đáng tin; prompt không đi qua argv/shell ở cả hai chế độ. |
| Nối chuỗi | env `SESSION_HANDOFF_CHAIN=<chainId>:<depth>` truyền cho phiên con | Không cần đoán phiên con từ phía file. |
| Dừng khi không tiến triển | Lưu dấu vân tay `git status --porcelain` + HEAD mỗi lần finish; nếu giống lần trước trong cùng chuỗi -> dừng | Đơn giản, không đọc nội dung hội thoại. |
| Thư mục | Mặc định toàn cục `~/.claude/session-handoff/<projectSlug>/`, `_shared.md` ở `<dir>/<rootSlug>/`; `handoffDir` tuyệt đối/`~` cùng cách, tương đối tính từ repo (`perSubmodule` chỉ áp cho dạng này); `--dir` ghi đè một lần qua cùng kiểm tra; chặn `..` và thư mục hệ thống | User chốt; tránh lẫn project và tránh commit nhầm. Lưu ý `state.json` của hook nằm chung `~/.claude/session-handoff/`, tách bằng thư mục con theo project. |
| Cấu hình | mặc định < `~/.claude/session-handoff.json` < `<project>/.claude/session-handoff.json`; kiểm tra tay | Lỗi -> dùng mặc định + cảnh báo trong output hook. Không zod để khỏi phụ thuộc runtime. |
| GitNexus | `gitnexusIndex: off|auto`; auto chỉ khi phát hiện `.gitnexus/` hoặc `gitnexus` trong PATH | Spawn mảng tham số, timeout; không index root nếu CLAUDE.md root cấm. |

## Giả định CHƯA kiểm chứng với Claude Code thật (phải ghi trong docs/báo cáo)

1. Stdin hook có `session_id`, `transcript_path`, `cwd`, `hook_event_name`, `stop_hook_active` (theo tài liệu hook; chưa chạy thật qua plugin).
2. Biến `${CLAUDE_PLUGIN_ROOT}` được mở rộng trong `hooks.json` (superpowers dùng cách này) và có thể không có trong SKILL.md.
3. Đầu ra JSON `systemMessage`, `decision: block`, `hookSpecificOutput.additionalContext` được Claude Code xử lý như mô tả.
4. Định dạng dòng transcript (`type: assistant`, `message.usage`, `message.model`, `isSidechain`, `timestamp`) — ĐÃ đối chiếu với một transcript thật trên máy dev Windows (chỉ xem tên khoá), nhưng định dạng có thể đổi theo phiên bản.
5. `claude -p` đọc prompt từ stdin: ĐÃ kiểm chứng bởi user (Windows, claude.exe). Chưa kiểm chứng: `claude '<prompt>'` (đối số vị trí) ở chế độ tương tác của launcher; bộ mở terminal macOS/Linux; `cmd /c start` trên mọi máy Windows.

## Tiêu chí hoàn thành (mỗi mục = ít nhất một test `node:test`, chạy offline)

- C1 Tính %: từ fixture transcript giả có SENTINEL; lấy dòng assistant chính mới nhất (bỏ sidechain, dòng hỏng, dòng cắt giữa); công thức đúng; bảng contextWindow theo model; transcript lớn chỉ đọc đuôi (kiểm bằng số byte đọc).
- C2 Không rò nội dung: stdout/stderr của hook và mọi file trạng thái không chứa SENTINEL.
- C3 Ngưỡng một lần/phiên: remindAt bắn một lần, autoAt bắn một lần, phiên khác độc lập, dọn trạng thái cũ.
- C4 Chế độ: off im lặng; remind đưa gợi ý compact/clear kèm lý do; auto đưa chỉ thị chạy skill handoff; `stop_hook_active` không chặn lần nữa.
- C5 maxChain: depth từ env; vượt maxChain thì không spawn và có thông báo; dừng khi dấu vân tay không đổi.
- C16 Nhật ký phiên ngầm: stdout+stderr vào `<slug>.next.log` qua fd, header chỉ metadata (không prompt/env), xoay vòng 5 MB, `finish` in `logFile`, `handoff-status` in `latestLog`.
- C17 Chế độ terminal: `continueMode` (schema + validator khớp), launcher theo OS với lệnh cố định và đường dẫn an toàn, bộ mở terminal theo OS (argv, không shell, có fallback, không có thì báo launcher), vẫn theo `maxChain`/chống vòng lặp, launcher luôn được ghi.
- C14 Thư mục toàn cục: `~`, tuyệt đối, slug theo submodule, `_shared.md` ở root slug, `--dir`, chặn `..`/thư mục hệ thống.
- C15 Schema cấu hình khớp 1-1 với validator (test chéo bằng ajv, devDependency).
- C6 Resolve thư mục: project (tương đối), `docs/handoff`, perSubmodule (qua .gitmodules), `_shared.md` ở root, cwd ở root, ngoài repo git.
- C7 Phát hiện gitnexus có/không (thư mục .gitnexus, PATH); không chạy khi off; không index root bị CLAUDE.md cấm; lệnh spawn đúng tham số.
- C8 Cấu hình: ưu tiên project > user > mặc định; file hỏng/giá trị sai -> mặc định + cảnh báo, không crash.
- C9 INDEX.md: tạo mới, thêm dòng, cập nhật dòng cùng slug (không nhân bản), escape ký tự bảng.
- C10 Spawn phiên mới (mock): argv cố định `-p` (không chứa văn bản sinh ra), prompt đi qua stdin, `shell:false` trừ `claude.cmd` có đường dẫn an toàn, đường dẫn lạ bị từ chối, cwd đúng, env chain đúng, detached, `continue: false` hoặc không resolve được thì không spawn; ghi `<slug>.resume.md`.
- C13 Remind đến cả Claude ở lượt kế tiếp đúng một lần, không block.
- C11 Cấu trúc plugin: manifest, tên skill = thư mục, hooks.json hợp lệ; `claude plugin validate` (chạy tay).
- C12 `tsc --noEmit` xanh.

## Bổ sung 0.1.3: hook giữa lượt và lưới an toàn

- Hook thêm: `PostToolUse` (matcher `*`), `PreCompact`, `SessionEnd`, cùng script `hook.ts`. Không thêm khoá cấu hình mới; hành vi theo `mode` (`off` tắt tất cả).
- PostToolUse rẻ: throttle 5 s VÀ 20 KB tăng thêm của transcript (mốc `check` theo phiên trong state), vẫn chỉ đọc đuôi; chỉ inject `additionalContext` (không chặn được).
- Snapshot cơ học: `session-<id>-<stamp>.snapshot.md` cạnh handoff, chỉ khi không có handoff mới hơn 30 phút; giữ 5; SessionEnd chỉ khi % >= remindAt hoặc có thay đổi chưa commit.
- C18 PostToolUse: throttle (thời gian và dung lượng), bắn một lần/ngưỡng dùng chung bộ nhớ với Stop/UserPromptSubmit, auto chỉ thị "hoàn tất bước hiện tại rồi chạy handoff" không block và Stop không bắn trùng, remind khác auto, `mode: off` im lặng.
- C19 Snapshot: không chứa SENTINEL (transcript, custom_instructions, reason) hay giá trị env; tối đa 50 tên file; retention 5; bị bỏ qua khi có handoff gần đây; đúng thư mục (global, perSubmodule); không có git vẫn ghi bản tối thiểu; PreCompact có systemMessage và không block; SessionEnd im lặng.
- C20 Hook không bao giờ làm lỗi phiên: tiến trình luôn exit 0 khi lỗi nội bộ, stdin hỏng hoặc rỗng, thư mục state không ghi được.
- Giả định chưa kiểm chứng thêm: PostToolUse hỗ trợ `additionalContext`; PreCompact/SessionEnd nhận `trigger`/`reason`; PreCompact hiển thị `systemMessage`.

## Hiệu năng của hook (0.1.3)

Hook chạy sau mỗi tool call, nên chi phí khởi động là yếu tố chính. Thay đổi: (1) phát hành `dist/hook.js` và `dist/handoff.js` đóng gói sẵn bằng esbuild (CommonJS, target node22, không minify, không sourcemap), commit vào repo; `.ts` vẫn là nguồn duy nhất; (2) đường nóng PostToolUse chỉ `stat` transcript và đọc mốc throttle từ state TRƯỚC khi nạp config; (3) `child_process`/`crypto` nạp lười qua `process.getBuiltinModule`; (4) bỏ top-level await trong hook.ts.

Đo trên máy dev (Windows 11, Node 24.16, transcript 1,8 MB, 7 lần mỗi ca, tiến trình `node` thật, RSS đỉnh = `process.resourceUsage().maxRSS`). `node -e ""` trống: 33 ms. Stdout giống hệt trước/sau cho mọi ca (338/400/448/0/228/0 byte).

| Ca | Trước (`node scripts/hook.ts`) ms med / max | RSS MB med / max | Sau (`node dist/hook.js`) ms med / max | RSS MB med / max |
|---|---|---|---|---|
| Stop | 101 / 109 | 71,8 / 72,0 | 59 / 62 | 58,8 / 58,9 |
| UserPromptSubmit | 103 / 110 | 71,8 / 72,0 | 60 / 67 | 58,7 / 58,9 |
| PostToolUse (không throttle, đọc transcript) | 103 / 120 | 71,8 / 71,9 | 60 / 65 | 58,8 / 58,9 |
| PostToolUse (bị throttle bỏ qua) | 94 / 99 | 71,2 / 71,6 | 43 / 58 | 53,9 / 54,0 |
| PreCompact (snapshot, chạy git) | 150 / 186 | 71,1 / 71,8 | 102 / 105 | 55,7 / 55,8 |
| SessionEnd (snapshot, chạy git) | 148 / 158 | 71,2 / 71,8 | 102 / 107 | 55,7 / 55,7 |
| PostToolUse, mode off | 93 / 104 | 71,1 / 71,3 | 44 / 45 | 54,1 / 54,1 |
| Stop, mode off | 91 / 107 | 70,9 / 71,2 | 43 / 45 | 53,9 / 53,9 |

Mục tiêu "PostToolUse bị throttle <= ~60 ms và <= ~58 MB": ĐẠT (43 ms, 53,9 MB; một lần đo khác cùng phương pháp ngay trước đó cho 41 ms / 51,1 MB; dao động giữa các lần chạy khoảng 3 MB). Ca đọc transcript (Stop, UserPromptSubmit, PostToolUse không throttle) ở 59-60 ms và 58,8 MB, nhỉnh hơn ngưỡng RSS 58 MB nhưng ngưỡng đó chỉ đặt cho ca bị throttle. Phần còn lại là chi phí nền của Node (~33 ms, ~50 MB) mà script không giảm được. PreCompact/SessionEnd chậm hơn vì chạy `git` (3 lần spawn), chấp nhận được vì hiếm.

Rủi ro: `dist/` có thể lệch nguồn nếu quên build; `test/dist.test.ts` build ra thư mục tạm và so với dist đã commit (bỏ qua khác biệt CRLF/LF; `.gitattributes` giữ `dist/` nguyên byte). Tiêu chí C21: dist cập nhật; bản đóng gói chỉ phụ thuộc builtin `node:*`; process-level test chạy cả `.ts` và `dist`; `validate-plugin` kiểm hooks.json trỏ file tồn tại.

## Vệ sinh bộ nhớ (0.2.0)

Bối cảnh: một handoff ~15 KB ≈ 4.200 token, `_shared.md` ~3 KB ≈ 900 token, một lần "tiếp tục" đọc ~5K token; đĩa không đáng kể, chi phí thật là token khi nạp. Trước 0.2.0 skill sửa handoff cùng slug tại chỗ (mất lịch sử), handoff khác slug giữ nguyên bản cũ có thể chứa quyết định đã bị thay mà không đánh dấu, `_shared.md` chỉ tăng.

Nguyên tắc: (1) lưu trữ chứ không xoá (không có lệnh xoá nào; prune chỉ di chuyển vào `archive/`, mặc định chỉ liệt kê); (2) token là chi phí thật nên quyết định đã thay chỉ giữ một dòng và phiên tiếp tục không đọc `archive/`; (3) neo theo git trước, GitNexus chỉ là gợi ý (chỉ mục có thể cũ); (4) mọi thứ cục bộ, chỉ đọc file trong thư mục handoff đã resolve, git với argv cố định không shell; (5) handoff cũ không cấu trúc vẫn dùng được.

Định dạng dòng quyết định: `- <D|S><n> [active|superseded|rejected] <YYYY-MM-DD> | text | why: ... | supersedes: ... | superseded-by: ... | anchors: a, b | head: <sha> | affects: ...` (khoá lạ bị bỏ qua; neo chỉ là đường dẫn tương đối không `..`; `head` là hex 7-40). CLI mới: `related`, `stale`, `prune`, `budget`; `resolve` trả thêm `head`; `index` nhận `--tags --area --status`. Hai khoá cấu hình tuỳ chọn: `archiveAfterDays` (1..3650, 30) và `maxHandoffTokens` (500..50000, 3000).

Quyết định thiết kế đáng chú ý: handoff vượt ngân sách được liệt kê với hành động `compact` (gập lại) chứ KHÔNG bị `--confirm` di chuyển, vì di chuyển handoff đang làm dở sẽ phá phiên tiếp tục. `prune` kéo theo file đi kèm (resume/launcher/log) của handoff được lưu trữ. Vì C21 đã dùng cho dist, các tiêu chí dưới đây đánh số tiếp từ C22.

- C22 Định dạng quyết định: format/parse khứ hồi, dòng superseded ngắn không neo, khoá lạ bỏ qua, neo/head không an toàn bị loại, `_shared` dùng `S<n>`, handoff cũ là "chưa cấu trúc".
- C23 INDEX: đọc index 4 cột cũ không mất dữ liệu, chuyển sang 7 cột, trường bỏ trống giữ giá trị cũ, `index` validate trạng thái/slug, đếm neo từ file.
- C24 Ngân sách và liên quan: ước lượng token = ký tự/3,2, cảnh báo vượt `maxHandoffTokens`, `related` chỉ trả handoff trùng thẻ/vùng/file neo và bỏ qua archived.
- C25 `stale`: repo git tạm (file đổi, bị xoá, không đổi), không neo, không git/head lạ, chỉ đọc trong thư mục handoff, gợi ý GitNexus chỉ khi bật + phát hiện, argv cố định, lỗi/timeout im lặng.
- C26 `prune`: dry-run không đổi gì; `--confirm` chuyển vào `archive/`, cập nhật INDEX, giữ nguyên nội dung, không đụng ngoài thư mục, không ghi đè khi trùng tên; mã nguồn không có lời gọi xoá file.
- C27 Resume prompt: chạy `stale` trước, chỉ dựa vào `[active]`, bỏ qua superseded và `archive/`; `finish` ghi vào file resume.
- Config: schema và validator khớp 1-1 cho `archiveAfterDays` và `maxHandoffTokens`.

### Hiệu năng hook sau 0.2.0 (đường nóng không chậm đi)

Tính năng vệ sinh bộ nhớ chỉ nằm trong `dist/handoff.js` (CLI); `dist/hook.js` chỉ thêm 2 khoá vào `config.ts` (25.642 -> 26.002 byte). Đo lại bằng cùng phương pháp (7 lần/ca, cùng máy, transcript 1,8 MB):

| Ca | 0.1.3 ms (med/max) | RSS MB | 0.2.0 ms (med/max) | RSS MB |
|---|---|---|---|---|
| PostToolUse (bị throttle) | 43 / 58 | 53,9 | 41 / 46 | 51,0 |
| PostToolUse (không throttle) | 60 / 65 | 58,8 | 58 / 58 | 56,0 |
| Stop | 59 / 62 | 58,8 | 56 / 60 | 56,0 |
| PreCompact | 102 / 105 | 55,7 | 97 / 100 | 53,1 |
| PostToolUse, mode off | 44 / 45 | 54,1 | 42 / 49 | 51,1 |

Không có hồi quy (chênh lệch nằm trong dao động đo giữa các lần chạy, ~3 ms và ~3 MB); mục tiêu throttle <= ~60 ms và <= ~58 MB vẫn đạt.

## Quy ước test: tự dọn

Nguyên nhân sự cố: `test/helpers.ts` chỉ gọi `mkdtempSync` và không bao giờ xoá, nên mỗi lần chạy suite để lại hàng chục thư mục `sh-test-*` trong thư mục tạm của hệ điều hành (tích tụ hàng nghìn thư mục).

- Mọi thư mục tạm của test phải tạo qua `tmp()` trong `test/helpers.ts` (không gọi `mkdtemp`/`os.tmpdir()` trực tiếp); `tmp()` ghi nhớ từng thư mục.
- Khi tiến trình test kết thúc (đạt hay lỗi), handler `exit` xoá ĐÚNG các thư mục tiến trình đó đã tạo (`rmSync` có `maxRetries`/`retryDelay` cho EBUSY trên Windows). `node --test` chạy mỗi file trong một tiến trình riêng và mỗi file nạp `helpers.ts`, nên mọi file tự dọn. Không bao giờ xoá theo mẫu tên.
- Bảo vệ chống tái diễn: nếu sau khi dọn vẫn còn thư mục, tiến trình test thoát với mã 1 (file test đó FAIL) và in `TEST HYGIENE`. `test/hygiene-tests.test.ts` kiểm chứng `cleanupTemp()` và rằng thư mục không do `tmp()` tạo thì không bị đụng tới.
- Test không được ghi vào thư mục home thật: mọi test dùng `isolatedEnv()` (HOME, USERPROFILE, CLAUDE_CONFIG_DIR, SESSION_HANDOFF_STATE_DIR tạm). `helpers.ts` liệt kê `~/.claude/session-handoff` thật trước và sau mỗi tiến trình test và FAIL nếu có file mới (trừ `state.json` của hook thật đang chạy trên máy; nếu bạn đồng thời lưu handoff thật vào thư mục đó khi chạy test thì có thể báo nhầm).
- Kiểm chứng bằng số (Windows, thư mục tạm của user): đếm `sh-test-*` trước = 45 (rác từ các lần chạy cũ, không bị xoá vì không do lần chạy này tạo), chạy cả suite 2 lần, đếm sau = 45; chênh lệch 0.
