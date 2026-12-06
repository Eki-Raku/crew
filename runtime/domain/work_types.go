package domain

type versionRef struct {
	ID       string `json:"id"`
	Revision int    `json:"revision"`
}

type artifact struct {
	Locator string `json:"locator"`
	Version string `json:"version"`
}

type objective struct {
	ID          string   `json:"id"`
	Revision    int      `json:"revision"`
	Mode        string   `json:"mode"`
	Original    string   `json:"original"`
	Constraints []string `json:"constraints"`
	Acceptance  []string `json:"acceptance"`
	Source      source   `json:"source"`
	RecordedAt  string   `json:"recorded_at"`
}

type step struct {
	ID           string     `json:"id"`
	Revision     int        `json:"revision"`
	Kind         string     `json:"kind"`
	Depends      []string   `json:"depends_on"`
	State        string     `json:"state"`
	Actor        *string    `json:"actor_id"`
	Input        *artifact  `json:"input"`
	Output       *artifact  `json:"output"`
	Evidence     []evidence `json:"evidence"`
	Execution    *string    `json:"execution_id"`
	TargetBefore *artifact  `json:"target_before"`
}

type workspace struct {
	ID     string  `json:"id"`
	Root   string  `json:"root"`
	Branch *string `json:"branch"`
	Target *string `json:"target_branch"`
}

type task struct {
	GitDelivery  *taskDelivery `json:"git_delivery,omitempty"`
	Rework       []reworkRound `json:"rework_history,omitempty"`
	ID           string        `json:"id"`
	Project      string        `json:"project_id"`
	Objective    versionRef    `json:"objective"`
	Cycle        *string       `json:"cycle_id"`
	Stage        *versionRef   `json:"stage"`
	Employee     string        `json:"employee_id"`
	State        string        `json:"state"`
	Workspace    workspace     `json:"workspace"`
	Steps        []step        `json:"steps"`
	Instructions string        `json:"instructions"`
	Acceptance   []string      `json:"acceptance"`
	Inputs       []artifact    `json:"inputs"`
}

type cycle struct {
	ID           string     `json:"id"`
	Revision     int        `json:"revision"`
	Mission      versionRef `json:"mission"`
	Stage        versionRef `json:"stage"`
	StageGoal    string     `json:"stage_goal"`
	State        string     `json:"state"`
	Observations []evidence `json:"observations"`
	Feedback     []evidence `json:"feedback"`
	Next         *string    `json:"next_trigger"`
}

type loop struct {
	Mission  versionRef `json:"mission"`
	State    string     `json:"state"`
	Cycles   []cycle    `json:"cycles"`
	Revision int        `json:"revision"`
}

type execution struct {
	EmployeeChannel   string      `json:"employee_channel_id,omitempty"`
	LocalSubscription bool        `json:"local_subscription,omitempty"`
	ChannelRevision   int         `json:"channel_revision,omitempty"`
	ID                string      `json:"id"`
	Project           string      `json:"project_id"`
	Task              string      `json:"task_id"`
	Step              versionRef  `json:"step"`
	Attempt           int         `json:"attempt"`
	Employee          string      `json:"employee_id"`
	Config            config      `json:"initial_config"`
	Objective         versionRef  `json:"objective"`
	Cycle             *string     `json:"cycle_id"`
	Stage             *versionRef `json:"stage"`
	Workspace         string      `json:"workspace_id"`
	Runner            *string     `json:"runner_id"`
	Session           *string     `json:"session_id"`
	State             string      `json:"state"`
	Confirmed         *string     `json:"last_confirmed_at"`
	Previous          *string     `json:"previous_execution_id"`
	Upstream          *string     `json:"upstream_ref"`
}

type signoff struct {
	Project   string         `json:"project_id"`
	Objective versionRef     `json:"objective"`
	Source    source         `json:"source"`
	Items     []acceptedItem `json:"items"`
}

type acceptedItem struct {
	Condition string     `json:"condition"`
	Task      string     `json:"task_id"`
	Step      versionRef `json:"step"`
	Execution string     `json:"execution_id"`
	Artifact  artifact   `json:"artifact"`
	Evidence  string     `json:"evidence_id"`
}

type dispatchArgs struct {
	Project        string     `json:"project_id"`
	Run            string     `json:"execution_id"`
	Task           string     `json:"task_id"`
	Step           versionRef `json:"step"`
	Employee       string     `json:"employee_id"`
	ConfigRevision int        `json:"config_revision"`
	Objective      versionRef `json:"objective"`
	Previous       *string    `json:"previous_execution_id"`
}

type update struct {
	Execution      string              `json:"execution_id"`
	Revision       int                 `json:"revision"`
	Field          string              `json:"field"`
	Value          string              `json:"value"`
	Status         string              `json:"status"`
	Evidence       []evidence          `json:"evidence"`
	NativeDelivery *NativeDutyDelivery `json:"native_delivery,omitempty"`
}

type goalUpdate struct {
	Execution string     `json:"execution_id"`
	Objective versionRef `json:"objective"`
	Status    string     `json:"status"`
	Evidence  []evidence `json:"evidence"`
}
