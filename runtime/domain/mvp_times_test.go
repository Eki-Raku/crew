package domain

import "testing"

func TestMVPTimingRequiresMatchingArtifactAndKeepsRecordingDistinct(t *testing.T) {
	const stamp = "2026-12-04T10:47:49.883984001Z"
	const recorded = "2026-12-04T10:47:49.903100900Z"
	const task = "task-1"
	run := "run-1"
	binding := artifact{"crew:reply:run-1", "version-1"}
	x := MVPExecution{ID: run, Artifact: &mvpArtifact{ID: "reply", Version: binding.Version, locator: binding.Locator},
		Review: &mvpReview{Outcome: "returned", Run: run}}
	target := mvpTimeTarget{task, &x}
	delivery := mvpTimingEvent{Kind: "execution.state", Source: source{"runner", "local-project-runner"}, RecordedAt: recorded}
	delivery.Data.Detail = "delivered "
	delivery.Data.Evidence = []evidence{{Source: source{"artifact", binding.Locator}, Artifact: artifact{binding.Locator, "version-2"}, Outcome: "observed"}}
	target.attach(1, delivery)
	if x.Delivery != nil {
		t.Fatal("delivery borrowed from another artifact version")
	}
	delivery.Data.Evidence[0].Artifact = binding
	target.attach(2, delivery)
	if x.Delivery == nil || x.Delivery.OccurredAt != "" || x.Delivery.RecordedAt != recorded || x.Delivery.EventSeq != 2 {
		t.Fatalf("recording time must stay distinct from unknown delivery time: %+v", x.Delivery)
	}

	review := mvpTimingEvent{Kind: "task.reviewed", Source: source{"user", "desktop"}, OccurredAt: stamp, RecordedAt: recorded}
	review.Data.Task, review.Data.Outcome, review.Data.Step = "other-task", "returned", step{Kind: "acceptance", Execution: &run, Input: &binding}
	target.attach(3, review)
	review.Data.Task, review.Data.Outcome = task, "accepted"
	target.attach(4, review)
	review.Data.Outcome, review.Data.Run = "returned", "other-run"
	target.attach(5, review)
	if x.Review.EventSeq != 0 || x.Review.RecordedAt != "" {
		t.Fatal("wrong task, execution or outcome supplied review time")
	}
	review.Data.Run = ""
	target.attach(6, review)
	review.RecordedAt = stamp
	target.attach(7, review)
	if x.Review.RecordedAt != recorded || x.Review.EventSeq != 6 {
		t.Fatalf("original registration precision or order lost: %+v", x.Review)
	}
}
