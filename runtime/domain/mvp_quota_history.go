package domain

import (
	"context"
	"database/sql"
	"encoding/json"
	"sort"
	"strings"
	"time"
)

const MVPQuotaHistoryOp = "quota.history.read"

func mvpReadQuotaHistory(ctx context.Context, tx *sql.Tx, raw json.RawMessage) (any, error) {
	var args struct {
		Project string `json:"project_id"`
		Channel string `json:"channel_id"`
		From    string `json:"from"`
		To      string `json:"to"`
	}
	if json.Unmarshal(raw, &args) != nil || strings.TrimSpace(args.Channel) == "" ||
		strings.TrimSpace(args.Project) == "" && (args.Project != "" || !IsMachineQuotaChannel(args.Channel)) {
		return nil, invalid("请选择额度渠道并提供查询区间。项目渠道需要项目 ID。")
	}
	from, lo, _ := mvpEventInstant(args.From)
	to, hi, _ := mvpEventInstant(args.To)
	if lo == "" || hi == "" || instantKey(lo) >= instantKey(hi) {
		return nil, invalid("查询起止时间须带 RFC 3339 偏移，且起始时间须早于结束时间。")
	}
	if !withinMVPLocalDays(from, to, lo, hi, time.UTC, 31) {
		return nil, invalid("额度历史的查询区间最多为 31 天。")
	}
	if args.Project != "" {
		targets, err := quotaTargets(ctx, tx, nil, args.Project, args.Channel)
		if err != nil {
			return nil, err
		}
		if len(targets) == 0 {
			return nil, reject("not_found", "找不到该项目的本机订阅渠道。")
		}
	}
	readings, err := quotaDisplayHistory(ctx, tx, args.Project, args.Channel, lo, hi)
	if err != nil {
		return nil, err
	}
	sort.SliceStable(readings, func(i, j int) bool {
		a, b := instantKey(readings[i].SampledAt), instantKey(readings[j].SampledAt)
		if a == b {
			return readings[i].Window < readings[j].Window
		}
		return a < b
	})
	for i := range readings {
		readings[i].AccountRef = ""
		readings[i].Group = ""
		readings[i].Model = ""
		readings[i].BreakBefore = false
	}
	return object{"channel_id": args.Channel, "readings": readings}, nil
}
