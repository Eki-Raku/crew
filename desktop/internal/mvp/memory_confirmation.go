package mvp

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"

	"crew.local/runtime/domain"
	wruntime "github.com/wailsapp/wails/v2/pkg/runtime"
)

// Each native alert must fit both a large unbroken Markdown paragraph and a
// source with many short lines. Cutting at UTF-8 boundaries preserves the text.
func memoryTextPages(markdown string) []string {
	var pages []string
	start, runes, lines := 0, 0, 0
	for i, ch := range markdown {
		if runes == 320 || lines == 11 {
			pages = append(pages, markdown[start:i])
			start, runes, lines = i, 0, 0
		}
		runes++
		if ch == '\n' || ch == '\u2028' || ch == '\u2029' || ch == '\r' && !strings.HasPrefix(markdown[i:], "\r\n") {
			lines++
		}
	}
	return append(pages, markdown[start:])
}

func confirmMemoryText(ctx context.Context, req domain.MVPRequest, c domain.MemoryConfirmation, dialog func(context.Context, wruntime.MessageDialogOptions) (string, error)) (bool, error) {
	var ref struct {
		Material string `json:"material_id"`
		Memory   string `json:"memory_id"`
	}
	if err := json.Unmarshal(req.Data, &ref); err != nil {
		return false, err
	}
	action := "发布"
	contextText := fmt.Sprintf("来源项目 %q\n资料编号 %s\n发布后，其他项目可以查阅并选用这份正文。", c.ProjectName, ref.Material)
	if c.Withdraw {
		action = "撤回"
		contextText = fmt.Sprintf("记忆编号 %s\n撤回后，后续派发停止使用这一版，已派发的执行保留原记录。", ref.Memory)
	}
	header := fmt.Sprintf("%q · 第 %d 版\n%s\nSHA-256  %s", c.Title, c.Revision, contextText, c.Digest)
	// Native dialog strings are NUL-terminated. Keep following text visible.
	if strings.ContainsRune(c.Markdown, 0) {
		header += "\n正文中的空字符以 ␀ 显示。"
	}
	pages := memoryTextPages(strings.ReplaceAll(c.Markdown, "\x00", "␀"))
	for page := 0; ; {
		last := page == len(pages)-1
		buttons := []string{action}
		if page > 0 {
			buttons = append(buttons, "上一页")
		}
		if !last {
			buttons = append(buttons, "下一页")
		}
		// The macOS bridge maps an unrecognized modal response to the
		// fourth slot. Leave that slot empty or assigned to cancellation.
		buttons = append(buttons, "取消")
		body := "Markdown 正文"
		if len(pages) > 1 {
			body += fmt.Sprintf(" · 第 %d/%d 页", page+1, len(pages))
		}
		answer, err := dialog(ctx, wruntime.MessageDialogOptions{
			Type: wruntime.QuestionDialog, Title: "确认" + action + "全局记忆",
			Message: header + "\n\n" + body + "\n" + pages[page],
			Buttons: buttons, DefaultButton: "取消", CancelButton: "取消",
		})
		switch {
		case err != nil:
			return false, err
		case answer == "下一页" && !last:
			page++
		case answer == "上一页" && page > 0:
			page--
		default:
			return answer == action, nil
		}
	}
}
