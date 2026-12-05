# CLAUDE.md — session-handoff

> Submodule của workspace `workspaces`. Là một plugin Claude Code (hook + skills + script hỗ trợ). Công nghệ: TypeScript (strict, nguồn duy nhất trong `scripts/`), esbuild (devDependency, chỉ để build) đóng gói thành `dist/*.js` ĐÃ COMMIT, Node >= 22.18, `node:test`. KHÔNG dùng Anthropic API/SDK, không cần ANTHROPIC_API_KEY.

# Language (MUST FOLLOW)

- Trả lời user bằng **tiếng Việt** (giải thích, tóm tắt, câu hỏi).
- Code, identifier, đường dẫn, lệnh, commit message, log giữ nguyên tiếng Anh.
- Comment trong code: giữ phong cách sẵn có của file, không dịch comment cũ.
- Lỗi trích từ log/tool: giữ nguyên bản gốc, rồi giải thích bằng tiếng Việt.

# Tooling

- Ưu tiên `rg` thay `grep`.
- Với code đã index bởi GitNexus: dùng `query`/`context`/`impact` thay vì grep tay.

# Behavior Rules (MUST FOLLOW)

1. **Clarify trước khi code** — task mơ hồ, nhiều cách hiểu, hoặc đụng định dạng dữ liệu / hợp đồng giữa các công cụ (định dạng input hook, transcript) → hỏi user, KHÔNG tự đoán.
2. **Simplicity first** — giải pháp đơn giản nhất chạy được; tái dùng pattern có sẵn.
3. **Surgical changes** — chỉ sửa tối thiểu, không refactor phần không liên quan.
4. **Define done** — nêu rõ tiêu chí hoàn thành / test case trước khi code (docs/design.md).
5. Task lớn: trình bày Understanding → Questions → Approach → Scope, chờ user xác nhận rồi mới code.

# Stack & Conventions

- Cấu trúc: `.claude-plugin/` (plugin.json + marketplace.json), `hooks/hooks.json`, `skills/<tên>/SKILL.md` (tiếng Anh, cho Claude đọc), `scripts/` (hook.ts, handoff.ts, build.ts, `lib/`), `dist/` (build, commit), `test/`, `docs/`.
- Tên plugin chỉ đặt ở `.claude-plugin/plugin.json` và `marketplace.json`; đừng rải tên cứng ở nơi khác (repo sẽ được đổi tên). Lưu ý: tên file cấu hình `session-handoff.json` là hợp đồng với người dùng, nằm trong `scripts/lib/config.ts`.
- Mã phải không phụ thuộc OS: dùng `path.join`, `spawn` với mảng tham số, không shell, không lệnh riêng OS.
- Hook CHỈ đọc trường số liệu của transcript (`message.usage`, `model`, `timestamp`, `isSidechain`); KHÔNG đọc/ghi/log nội dung hội thoại. Test dùng chuỗi SENTINEL để chứng minh.
- Không chạy `claude -p` thật trong test (tốn lượt dùng): mock spawn.
- Test TỰ DỌN: mọi thư mục tạm tạo bằng `tmp()` trong `test/helpers.ts` (không gọi `mkdtemp`/`os.tmpdir()` trực tiếp); helper xoá đúng các thư mục nó tạo khi tiến trình test thoát và fail nếu còn sót hoặc nếu test ghi vào `~/.claude/session-handoff` thật. Test luôn dùng `isolatedEnv()` (HOME/USERPROFILE/CLAUDE_CONFIG_DIR/state tạm).
- `dist/hook.js` và `dist/handoff.js` là JS đóng gói sẵn từ `scripts/hook.ts` / `scripts/handoff.ts` (hook chạy sau MỖI tool call nên phải khởi động nhanh; bản cài từ marketplace không có bước build và không có node_modules). KHÔNG sửa tay `dist/`: sửa `.ts`, chạy `corepack pnpm build`, commit cả `dist/`. Test `test/dist.test.ts` fail nếu dist lệch nguồn.
- Đường nóng của hook (PostToolUse) phải nhẹ: không import/khởi tạo module không dùng (nạp lười `child_process`, `crypto` qua `scripts/lib/lazy.ts`), kiểm throttle trước khi nạp config.
- Lệnh: `corepack pnpm install --ignore-workspace` (pnpm có thể báo ignored build scripts của esbuild; bỏ qua được), `corepack pnpm build`, `corepack pnpm test`, `corepack pnpm typecheck`, `corepack pnpm validate`.

# Git workflow (MANDATORY)

- `git pull` (merge). FORBIDDEN: `git pull --rebase`, `git rebase` trên nhánh dùng chung.
- `git pull` và merge trước khi sửa bất cứ thứ gì.
- `main` là nhánh mặc định/ổn định: KHÔNG commit thẳng, chỉ merge từ `dev`.
- Phát triển hằng ngày trên nhánh `dev`. `feature/*`, `fix/*` là tuỳ chọn cho thay đổi lớn: merge vào `dev` rồi xoá nhánh.
- Trailer `Co-Authored-By` chỉ là tài khoản của người dùng đang làm việc; FORBIDDEN ghi tên model/Claude hay `noreply@anthropic.com`.
- Commit nhiều dòng: dùng `git commit -F <file>`.
- Repo này là submodule: push repo này TRƯỚC, rồi mới bump con trỏ ở repo root `workspaces`.
- Trong submodule luôn `git switch <branch>` trước khi commit (tránh detached HEAD).

# Security

- Không commit secret; dùng `.env` (đã ignore) và cập nhật `.env.example` khi thêm biến.
- Validate mọi input từ ngoài (stdin hook, file cấu hình, transcript).
- Handoff chứa nội dung dẫn xuất từ hội thoại: không commit lên repo công khai (xem README).

# Session handoff

- Khi chạy Claude Code trong repo này và dùng skill `handoff` (plugin session-handoff), luôn truyền `--dir docs/handoff` cho mọi lệnh của skill để handoff của repo này nằm tại `docs/handoff/` trong chính repo này.
- Điều liên quan nhiều repo/submodule ghi vào file chung `_shared.md` (xem hướng dẫn của skill), không ghi vào handoff riêng của repo.
- `docs/handoff/` chứa nội dung dẫn xuất từ hội thoại: đọc lại trước khi commit; không đưa token, secret hay dữ liệu cá nhân vào.

