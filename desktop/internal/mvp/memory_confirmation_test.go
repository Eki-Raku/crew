package mvp

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"testing"
	"unicode/utf8"

	"crew.local/runtime/domain"
	wruntime "github.com/wailsapp/wails/v2/pkg/runtime"
)

func TestMemoryConfirmationDesktopPublishesOnlyReviewedText(t *testing.T) {
	t.Setenv("CREW_DESKTOP_DATA_DIR", t.TempDir())
	d := &Service{ctx: t.Context()}
	defer d.Shutdown(t.Context())

	button := ""
	var prompts []wruntime.MessageDialogOptions
	dialog := func(_ context.Context, options wruntime.MessageDialogOptions) (string, error) {
		if options.DefaultButton != "取消" || options.CancelButton != "取消" {
			t.Fatal("confirmation must default to cancellation")
		}
		prompts = append(prompts, options)
		return button, nil
	}
	call := func(op, id string, data map[string]any, wantProblem string) map[string]any {
		t.Helper()
		raw, err := json.Marshal(map[string]any{"op": op, "request_id": id, "data": data})
		if err != nil {
			t.Fatal(err)
		}
		out, err := d.callMVP(string(raw), dialog)
		var r domain.MVPReply
		if err != nil || json.Unmarshal([]byte(out), &r) != nil || (wantProblem == "") != r.OK {
			t.Fatalf("%s returned %s, %v", op, out, err)
		}
		if wantProblem != "" {
			if r.Error == nil || r.Error.Code != wantProblem {
				t.Fatalf("%s expected %s, got %s", op, wantProblem, out)
			}
			return nil
		}
		return r.Data.(map[string]any)
	}
	p := call("project.create", "project", map[string]any{"name": "规范项目", "directory": t.TempDir()}, "")["project_id"]
	create := func(id, markdown string) string {
		return call("material.create", id, map[string]any{"project_id": p, "title": "产品规范", "markdown": markdown}, "")["material_id"].(string)
	}
	const body = "# 第二份规范\n\n  原样保留尾空格  \n"
	first, second := create("one", "# 第一份规范"), create("two", body)
	read := call("material.read", "", map[string]any{"project_id": p, "material_id": second}, "")
	if len(prompts) != 0 {
		t.Fatal("ordinary project operations requested global confirmation")
	}
	data := map[string]any{"project_id": p, "material_id": second, "revision": 1, "digest": read["digest"]}
	button = "取消"
	call("memory.publish", "approve", data, "cancelled")
	if len(prompts) != 1 || !strings.HasSuffix(prompts[0].Message, body) || !strings.Contains(prompts[0].Message, second) ||
		strings.Contains(prompts[0].Message, first) || !strings.Contains(prompts[0].Message, read["digest"].(string)) ||
		!slices.Equal(prompts[0].Buttons, []string{"发布", "取消"}) {
		t.Fatalf("confirmation did not identify the exact copy: %+v", prompts)
	}
	if n := len(call("memory.list", "", map[string]any{}, "")["memories"].([]any)); n != 0 {
		t.Fatal("cancelled publication was stored")
	}
	button = "发布"
	mem := call("memory.publish", "approve", data, "")
	call("memory.publish", "approve", data, "")
	if len(prompts) != 2 {
		t.Fatal("committed publication reopened confirmation")
	}
	button = "撤回"
	call("memory.withdraw", "withdraw", map[string]any{"memory_id": mem["memory_id"], "revision": 1, "digest": read["digest"]}, "")
	last := prompts[len(prompts)-1]
	if last.Title != "确认撤回全局记忆" || !strings.Contains(last.Message, mem["memory_id"].(string)) ||
		!strings.HasSuffix(last.Message, body) || !slices.Equal(last.Buttons, []string{"撤回", "取消"}) {
		t.Fatalf("withdrawal did not identify the reviewed memory: %+v", last)
	}
}

func TestMemoryConfirmationPagesPreserveMarkdownAndAllowExplicitAction(t *testing.T) {
	req := domain.MVPRequest{Data: json.RawMessage(`{"material_id":"doc"}`)}
	body := strings.Repeat("甲🙂終", 170) + "\r\n" + strings.Repeat("第二段\r\n", 24) + "末尾正文  \n"
	c := domain.MemoryConfirmation{Title: "测试", Revision: 1, Markdown: body}
	pages := memoryTextPages(body)
	if len(pages) < 3 || strings.Join(pages, "") != body {
		t.Fatal("pagination lost or duplicated Markdown")
	}
	visit, back := 0, false
	var displayed strings.Builder
	ok, err := confirmMemoryText(t.Context(), req, c, func(_ context.Context, o wruntime.MessageDialogOptions) (string, error) {
		marker := fmt.Sprintf("Markdown 正文 · 第 %d/%d 页\n", visit+1, len(pages))
		_, content, found := strings.Cut(o.Message, marker)
		if !found || content != pages[visit] || !utf8.ValidString(content) || o.CancelButton != "取消" || o.DefaultButton != "取消" {
			t.Fatalf("incorrect Markdown page %d", visit+1)
		}
		if !slices.Contains(o.Buttons, "发布") || len(o.Buttons) > 4 || len(o.Buttons) == 4 && o.Buttons[3] != "取消" {
			t.Fatalf("unsafe or missing action on page %d: %v", visit+1, o.Buttons)
		}
		if visit == 1 && !back {
			if !slices.Contains(o.Buttons, "上一页") {
				t.Fatal("cannot return to reviewed page")
			}
			back = true
			visit--
			displayed.Reset()
			return "上一页", nil
		}
		displayed.WriteString(content)
		if visit == len(pages)-1 {
			return "发布", nil
		}
		if !slices.Contains(o.Buttons, "下一页") {
			t.Fatal("cannot view the next page")
		}
		visit++
		return "下一页", nil
	})
	if !ok || err != nil || !back || displayed.String() != body {
		t.Fatalf("expected a complete, explicitly approved review: %t, %v", ok, err)
	}

	for _, tc := range []struct {
		withdraw bool
		page     int
		action   string
	}{{false, 1, "发布"}, {true, 1, "撤回"}, {false, 2, "发布"}, {true, 2, "撤回"}} {
		c.Withdraw = tc.withdraw
		visited := 0
		ok, err := confirmMemoryText(t.Context(), req, c, func(_ context.Context, o wruntime.MessageDialogOptions) (string, error) {
			visited++
			if !slices.Contains(o.Buttons, tc.action) || o.DefaultButton != "取消" {
				t.Fatalf("missing explicit action on page %d: %v", visited, o.Buttons)
			}
			if visited < tc.page {
				return "下一页", nil
			}
			return tc.action, nil
		})
		if err != nil || !ok || visited != tc.page {
			t.Fatalf("%s on page %d: %v (%v)", tc.action, tc.page, ok, err)
		}
	}
	c.Withdraw = false
	for _, unexpected := range []string{"取消", "", "未知应答", "撤回"} {
		ok, err := confirmMemoryText(t.Context(), req, c, func(context.Context, wruntime.MessageDialogOptions) (string, error) {
			return unexpected, nil
		})
		if ok || err != nil {
			t.Fatalf("action %q on the first page authorized a long document", unexpected)
		}
	}
	failure := errors.New("dialog unavailable")
	c.Markdown = "首段\x00尾段"
	ok, err = confirmMemoryText(t.Context(), req, c, func(_ context.Context, o wruntime.MessageDialogOptions) (string, error) {
		if strings.ContainsRune(o.Message, 0) || !strings.HasSuffix(o.Message, "首段␀尾段") {
			t.Fatal("native string would truncate the reviewed text at a NUL byte")
		}
		return "发布", failure
	})
	if ok || !errors.Is(err, failure) {
		t.Fatal("failed dialog reported approval")
	}
}
