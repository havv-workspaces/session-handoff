# Cấu hình session-handoff (hợp đồng cho công cụ khác)

Công cụ khác (ví dụ trang cài đặt của agentdeck) có thể ghi file cấu hình theo schema
[../schema/session-handoff.config.schema.json](../schema/session-handoff.config.schema.json) (JSON Schema 2020-12).

## File và thứ tự ưu tiên

mặc định < `~/.claude/session-handoff.json` (người dùng) < `<repo>/.claude/session-handoff.json` (project).
Mỗi khoá được gộp riêng, TRỪ các khoá "chỉ cấu hình người dùng" (xem dưới). `~` ở đây là thư mục `CLAUDE_CONFIG_DIR` nếu đặt, nếu không là `~/.claude`.
File là JSON thuần (BOM được chấp nhận). Khoá lạ được bỏ qua (reader chỉ cảnh báo). Giá trị sai bị bỏ, dùng mặc định, và cảnh báo hiện trong output của hook; không bao giờ crash.

## Độ tin cậy của file project (sau 0.2.1)

File `<repo>/.claude/session-handoff.json` nằm trong repo nên có thể do người khác viết (repo được clone). Vì vậy nó KHÔNG đáng tin:

- Các khoá `mode`, `remindAt`, `autoAt`, `contextWindow`, `continue`, `continueMode`, `maxChain`, `gitnexusIndex` (quyết định phiên có tự chạy gì, khi nào) chỉ có hiệu lực khi nằm ở `~/.claude/session-handoff.json`. Trong file project chúng bị bỏ qua và có một cảnh báo cho mỗi khoá (không kiểm tra giá trị).
- Khoá project-settable: `handoffDir` (chỉ đường dẫn TƯƠNG ĐỐI nằm trong repo, không `..`, không tuyệt đối, không `~`, không `.git`, không đi qua symlink/junction ra ngoài repo), `perSubmodule`, `language`, `archiveAfterDays`, `maxHandoffTokens`.
- `handoffDir` trong file người dùng (và `--dir`) vẫn được là `~`/tuyệt đối nhưng bị chặn các vị trí nhạy cảm: `~/.claude/{commands,skills,agents,hooks,plugins}`, `~/.claude/settings*.json`, `~/.ssh`, `~/.config`, `~/.aws`, `~/.gnupg` (và cùng các thư mục đó dưới `CLAUDE_CONFIG_DIR`), so sánh theo realpath, không phân biệt hoa/thường trên Windows. Kiểm tra lại lúc resolve (thư mục cuối cùng, gồm cả `<projectSlug>`).
- Văn bản cảnh báo (có thể vào output hiển thị cho model) được làm sạch: bỏ ký tự điều khiển/xuống dòng, giới hạn độ dài, tên khoá chỉ gồm `[A-Za-z0-9_.-]`.

## Khoá

| Khoá | Kiểu / khoảng | Mặc định | Ghi chú |
|---|---|---|---|
| `mode` | `off` \| `remind` \| `auto` | `remind` | |
| `remindAt` | số, (0,100] | `70` | phải < `autoAt`, nếu không cả hai về mặc định |
| `autoAt` | số, (0,100] | `85` | |
| `contextWindow` | số >= 1000, hoặc bảng `{ "<chuỗi con model>": số >= 1000 }` (không rỗng) | `1000000` | khoá `default` là dự phòng của bảng; chuỗi dài nhất thắng |
| `continueMode` | `headless` \| `terminal` | `headless` | cách `continue: true` mở phiên mới; khoá tuỳ chọn thêm ở 0.1.2 (MINOR của hợp đồng, reader cũ bỏ qua) |
| `maxChain` | số nguyên 1..20 | `3` | số phiên tối đa trong chuỗi, tính cả phiên gốc |
| `archiveAfterDays` | số nguyên 1..3650 | `30` | `prune` liệt kê handoff `done` quá số ngày này (và snapshot/log/resume/launcher cũ) làm ứng viên lưu trữ; thêm ở 0.2.0 |
| `maxHandoffTokens` | số nguyên 500..50000 | `3000` | ngân sách token cho một handoff (ước lượng ký tự/3,2); `budget`/`prune` cảnh báo khi vượt; thêm ở 0.2.0 |
| `continue` | boolean | `false` | tự mở phiên kế tiếp (theo `continueMode`) khi `mode: auto` |
| `handoffDir` | chuỗi không rỗng, không có đoạn `..` | `~/.claude/session-handoff` | xem dưới |
| `perSubmodule` | boolean | `false` | chỉ có nghĩa với `handoffDir` tương đối |
| `gitnexusIndex` | `off` \| `auto` | `off` | |
| `language` | `auto` \| `vi` \| `en` | `auto` | |

### handoffDir

- `~` hoặc `~/...` (mở rộng bằng thư mục home, không qua shell) hoặc đường dẫn tuyệt đối: thư mục toàn cục. Handoff nằm ở `<handoffDir>/<projectSlug>/`; `INDEX.md` ở cùng đó; `_shared.md` ở `<handoffDir>/<rootSlug>/_shared.md`. `projectSlug` = đường dẫn submodule so với root (ký tự ngoài `[A-Za-z0-9._-]` thành `-`, ví dụ `node-apps-agentdeck`), hoặc tên thư mục repo khi không phải submodule; `rootSlug` = tên thư mục repo gốc.
- Tương đối: tính từ gốc repo; với `perSubmodule: true` trong submodule thì `<submodule>/<handoffDir>`, còn `_shared.md` ở root.
- Đường dẫn tuyệt đối không được là thư mục hệ thống (`/etc`, `/usr`, `C:\Windows`, ...) hoặc thư mục cấp cao nhất (gốc ổ đĩa, `/home`).
- CLI `resolve --dir <đường dẫn>` ghi đè khoá này cho một lần chạy, qua cùng kiểm tra.

## Kiểm tra

`test/schema.test.ts` kiểm tra schema và validator trong `scripts/lib/config.ts` cho cùng kết luận trên một bộ giá trị hợp lệ/không hợp lệ (dùng ajv, chỉ là devDependency).
