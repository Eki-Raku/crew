const $ = (id) => document.getElementById(id);
const fragment = new URLSearchParams(location.hash.slice(1));
const token = fragment.get("token") || sessionStorage.getItem("crew-token");
if (token) sessionStorage.setItem("crew-token", token);
if (fragment.has("token")) {
  sessionStorage.setItem("crew-directory", fragment.get("directory") || "");
  if (fragment.has("directory")) sessionStorage.removeItem("crew-project");
  else if (fragment.has("project")) sessionStorage.setItem("crew-project", fragment.get("project"));
}
const startDirectory = sessionStorage.getItem("crew-directory") || "";
const state = {
  project:
    fragment.get("project") || sessionStorage.getItem("crew-project") || "",
  projects: [],
  roles: [],
  tasks: [],
  runtimes: [],
  bindings: [],
  tickets: [],
  routes: null,
  taskDetails: new Map(),
  active: "",
  view: "tasks",
  filter: "",
  search: "",
  mobileListOpen: false,
  serial: 0,
  detailSerial: 0,
  nextCursor: null,
};
if (location.hash) history.replaceState(null, "", location.pathname);

const phases = {
  todo: "待办",
  open: "待办",
  pending: "待办",
  draft: "待办",
  queued: "等待派发",
  dispatch_pending: "待派发",
  working: "工作中",
  active: "工作中",
  running: "工作中",
  implementing: "实施中",
  reviewing: "评审中",
  waiting_review: "待评审",
  needs_review: "待评审",
  awaiting_acceptance: "待签收",
  ready: "待签收",
  awaiting_assignment: "待指派",
  paused: "已暂停",
  blocked: "已阻塞",
  changes_needed: "待修订",
  cancel_pending: "取消中",
  cancelling: "取消中",
  cancelled: "已取消",
  completed: "已完成",
  done: "已完成",
  reconcile_required: "待核对",
  changes_requested: "待修订",
  waiting_acceptance: "待签收",
  needs_reconcile: "待核对",
};

const CLOSED_PHASES = new Set([
  "completed",
  "done",
  "cancelled",
  "archived",
  "deleted",
  "trashed",
]);

const taskTypePresets = [
  ["backend_fix", "开发与修复"],
  ["frontend", "前端与体验"],
  ["review", "独立评审"],
  ["design", "方案与架构"],
  ["acceptance", "验收与测试"],
];

const taskTypeLabels = {
  backend_fix: "开发与修复",
  frontend: "前端与体验",
  review: "独立评审",
  design: "方案与架构",
  acceptance: "验收与测试",
};

const workflowLabels = {
  independent_review: "独立评审",
  simple: "简单修复",
  consultation: "咨询",
};

const acceptanceModeLabels = {
  human: "人工签收",
  review: "独立评审通过后完成",
  delivery: "交付即完成",
};

const stageLabels = {
  implementation: "实施",
  review: "独立评审",
};

const attemptStatusLabels = {
  dispatch_pending: "待派发确认",
  running: "运行中",
  stopped: "已停止",
  delivered: "已交付",
  reviewed: "已评审",
  failed: "执行失败",
  cancelling: "取消中",
  cancelled: "已取消",
  superseded: "已替代",
  unknown: "待核对",
};

const sessionStateLabels = {
  idle: "空闲",
  running: "运行中",
  stopped: "已停止",
  unknown: "状态未知",
};

const ticketKindLabels = {
  start: "新建会话",
  launch: "派发启动",
  open: "打开终端",
};

const ticketStateLabels = {
  reserved: "已预留",
  worker_requested: "已请求后台启动",
  open_requested: "已请求开窗",
  claimed: "已认领",
  opened: "已打开（旧版）",
  awaiting_receipt: "等待宿主回执",
  bound: "已绑定会话",
  running: "运行中",
  unknown: "状态未知（待核对）",
  finished: "已完成",
  not_started: "未启动",
  stopped: "已停止",
  failed: "启动失败",
};

const processObsLabels = {
  matching: "仍在运行（matching）",
  gone_or_reused: "已退出或 PID 已复用（gone_or_reused）",
  unverifiable: "无法核实（unverifiable）",
};

const obsKeyLabels = {
  worker: "工作进程（worker）",
  launcher: "启动器（launcher）",
  host: "宿主进程（host）",
  group: "进程组（group）",
  terminal: "原终端（terminal）",
};

const ticketKindLabel = (kind) => ticketKindLabels[kind] || kind || "票据";
const ticketStateLabel = (value) => ticketStateLabels[value] || value || "未知";
const processObsLabel = (value) => processObsLabels[value] || value || "未知";
const obsKeyLabel = (key) => obsKeyLabels[key] || key;

function isLegacyOpenedTicket(ticket) {
  return Boolean(
    ticket &&
      ticket.kind === "open" &&
      ticket.legacy &&
      ticket.state === "opened",
  );
}

function ticketStatusParams(ticketRef, fallbackProject = state.project) {
  const params = {
    project_id: ticketRef?.project_id || fallbackProject,
    kind: ticketRef?.kind,
    ticket_id:
      ticketRef?.ticket_id || ticketRef?.open_id || ticketRef?.start_id,
  };
  if (ticketRef?.session_id) params.session_id = ticketRef.session_id;
  return params;
}

function renderObservations(
  observations,
  title = "进程观测（只读）",
  showEmpty = false,
) {
  const entries = Object.entries(observations || {});
  if (!entries.length) {
    if (!showEmpty) return null;
    return block(
      title,
      el("p", "当前无活动进程或原终端匹配记录（observations 为空）。", "small"),
    );
  }
  return block(
    title,
    facts(entries.map(([k, v]) => [obsKeyLabel(k), processObsLabel(v)])),
  );
}

function formatObservationsSummary(observations) {
  const entries = Object.entries(observations || {});
  if (!entries.length) return "";
  return entries
    .map(([k, v]) => `${obsKeyLabel(k)}：${processObsLabel(v)}`)
    .join("；");
}

const sourceLabels = {
  user: "用户",
  worker: "执行角色",
  host_hook: "宿主回执",
  native_cli: "本机 CLI",
  crew: "Crew 系统",
  migration: "旧数据迁移",
  legacy_import: "旧运行迁入",
};

const pendingReconcileRequests = new Map();

const eventTypeLabels = {
  "task.created": "创建任务",
  "attempt.dispatched": "派发任务",
  "attempt.started": "开始执行",
  "attempt.stopped": "宿主运行结束",
  "attempt.failed": "执行失败",
  "attempt.unknown": "运行状态待核对",
  "task.progress": "更新进展",
  "task.delivered": "提交交付",
  "task.reviewed": "独立评审",
  "task.accepted": "人工签收",
  "task.changes_requested": "签收人退回修改",
  "policy.updated": "更新任务约束",
  "task.pause": "暂停任务",
  "task.resume": "恢复任务",
  "task.cancel": "取消任务",
  "task.reconcile": "核对运行状态",
  "task.archived": "归档任务",
  "task.restored": "还原任务",
  "task.imported": "迁入历史快照",
  "context.compacted": "观测到上下文压缩",
  "context.compaction_warning": "达到压缩提醒阈值",
  "context.compaction_unverified": "收到未核对压缩回调",
};

const triggerLabels = {
  auto: "自动压缩",
  manual: "手动压缩",
  unspecified: "未注明触发方式",
};

const groupName = (group) => (group === "coordination" ? "协调组" : "执行组");
const taskId = (task) => task.task_id;
const statusLabel = (phase) => phases[phase] || phase || "待办";
const sourceLabel = (source) => sourceLabels[source] || source || "";
const eventLabel = (type) => eventTypeLabels[type] || type || "事件";
const sessionStateLabel = (value) =>
  sessionStateLabels[value] || value || "状态未知";
const taskTypeLabel = (value) => taskTypeLabels[value] || value || "未分类";

function roleLookup(id, task = null) {
  if (!id) return null;
  const fromCatalog = state.roles.find((role) => role.role_id === id);
  if (fromCatalog) return fromCatalog;
  const fromParticipants = (task?.participants || []).find(
    (person) => person.role_id === id,
  );
  if (fromParticipants) return fromParticipants;
  const fromAttempts = (task?.attempts || []).find(
    (attempt) => attempt.role_id === id,
  );
  if (fromAttempts) {
    return {
      role_id: fromAttempts.role_id,
      display_name: fromAttempts.role_name || fromAttempts.role_id,
    };
  }
  return null;
}

const roleName = (id, task = null) =>
  roleLookup(id, task)?.display_name || id || "未指派";

function bindingSource(bindingId) {
  if (!bindingId) return "";
  const found = state.bindings.find((b) => b.binding_id === bindingId);
  if (!found?.source || found.source.startsWith("session:")) return "";
  return found.source;
}

const attentionFilters = {
  mine: "等我处理", review: "待派评审", working: "工作中",
  blocked: "有阻塞", waiting: "等待中", verify: "待核对",
};
const listParams = () => ({
  ...projectParams(),
  ...(state.filter ? { attention: state.filter } : {}),
  ...(state.search.trim() ? { search: state.search.trim() } : {}),
  order: "attention",
  read_only: true,
});
let searchTimer;

const timeLabel = (value) => {
  if (!value) return "";
  const date = new Date(
    typeof value === "number" && value < 1e12 ? value * 1000 : value,
  );
  return Number.isNaN(date.getTime())
    ? String(value)
    : date.toLocaleString("zh-CN", { hour12: false });
};

function el(tag, text, className) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function button(label, fn, cls = "") {
  const node = el("button", label, cls);
  node.type = "button";
  node.addEventListener("click", () =>
    Promise.resolve().then(fn).catch(showError),
  );
  return node;
}

function status(text = "", error = false, detailsNode = null) {
  const box = $("status");
  box.hidden = !text && !detailsNode;
  box.classList.toggle("error", error);
  box.replaceChildren();
  if (text) box.append(el("div", text));
  if (detailsNode) box.append(detailsNode);
}

function projectDisplayName(projectId) {
  if (!projectId) return "—";
  const found = state.projects.find((p) => p.project_id === projectId);
  return found ? `${found.name}（${projectId}）` : projectId;
}

function buildErrorDetailsNode(error) {
  const details = error?.details;
  if (!details || typeof details !== "object") return null;
  const wrap = el("div", null, "error-details");
  if (Array.isArray(details.tickets) && details.tickets.length) {
    wrap.append(
      el(
        "div",
        `阻塞中的运行票据（共 ${details.tickets.length} 张）：`,
        "small",
      ),
    );
    const list = el("div", null, "ticket-list");
    for (const t of details.tickets) {
      const card = el("div", null, "ticket-card");
      const head = el("div", null, "ticket-card-head");
      head.append(
        el(
          "strong",
          `${ticketKindLabel(t.kind)}（${t.kind}） · ${t.ticket_id}`,
        ),
        ticketStateBadge(t.state),
      );
      card.append(
        head,
        facts([
          ["项目", projectDisplayName(t.project_id || details.project_id)],
          [t.legacy ? "原票号" : "精确票号", t.ticket_id],
          ["已知会话", t.session_id || "无（尚未绑定）"],
          ["revision", t.revision != null ? String(t.revision) : "—"],
          ["已记录终端", t.terminal],
          ["说明", t.detail || t.reason],
          ["当前观测", formatObservationsSummary(t.observations)],
        ]),
      );
      const acts = el("div", null, "actions");
      acts.append(
        button("查看 / 处理票据", () =>
          openTicketDialog({
            ...t,
            project_id: t.project_id || details.project_id || state.project,
          }),
        ),
      );
      card.append(acts);
      list.append(card);
    }
    wrap.append(list);
    return wrap;
  }
  if (details.ticket_id && details.kind) {
    const card = el("div", null, "ticket-card");
    const head = el("div", null, "ticket-card-head");
    head.append(
      el(
        "strong",
        `${ticketKindLabel(details.kind)}（${details.kind}） · ${details.ticket_id}`,
      ),
      ticketStateBadge(details.state),
    );
    const isReconcileRequired =
      error?.code === "RECONCILE_REQUIRED" ||
      details.error_code === "RECONCILE_REQUIRED";
    const ticketDetail =
      details.detail ||
      (details.reason && details.reason !== details.state ? details.reason : "");
    const reasonText = isReconcileRequired
      ? error?.rawMessage || ticketDetail || details.reason || ""
      : ticketDetail || details.reason || "";
    card.append(
      head,
      facts([
        ["项目", projectDisplayName(details.project_id || state.project)],
        [details.legacy ? "原票号" : "精确票号", details.ticket_id],
        ["已知会话", details.session_id || "无（尚未绑定）"],
        ["精确安装 ID", details.installation_id],
        ["原生会话 ID", details.native_id],
        ["当前 revision", details.revision != null ? String(details.revision) : "—"],
        ["唤醒代数（wake_gen）", details.wake_gen != null ? String(details.wake_gen) : null],
        ["已记录终端", details.terminal],
        [
          "错误码",
          error?.code === "RECONCILE_REQUIRED"
            ? "RECONCILE_REQUIRED"
            : details.error_code,
        ],
        ["原因", reasonText],
        [
          "票据说明",
          isReconcileRequired && ticketDetail && ticketDetail !== reasonText
            ? ticketDetail
            : null,
        ],
      ]),
    );
    const obsBlock = renderObservations(
      details.observations,
      "当前观测（observations）",
      isReconcileRequired,
    );
    if (obsBlock) card.append(obsBlock);
    const ticketPayload = {
      ...details,
      project_id: details.project_id || state.project,
    };
    const acts = el("div", null, "actions");
    acts.append(
      button("查看最新票据状态", () => openTicketDialog(ticketPayload)),
    );
    if (Array.isArray(details.actions) && details.actions.includes("reconcile")) {
      acts.append(
        button("按最新状态核对", () => openTicketReconcileDialog(ticketPayload)),
      );
    }
    card.append(acts);
    wrap.append(card);
    return wrap;
  }
  const hasObs =
    details.observations &&
    typeof details.observations === "object" &&
    Object.keys(details.observations).length > 0;
  const fallbackReason =
    details.detail ||
    details.reason ||
    (error?.code === "RECONCILE_REQUIRED" ? error.rawMessage : "");
  if (hasObs || (error?.code === "RECONCILE_REQUIRED" && fallbackReason)) {
    const card = el("div", null, "ticket-card");
    card.append(
      facts([
        ["错误码", error?.code || details.error_code],
        ["原因", fallbackReason || error?.rawMessage],
      ]),
    );
    const obsBlock = renderObservations(
      details.observations,
      "当前观测（observations）",
      error?.code === "RECONCILE_REQUIRED",
    );
    if (obsBlock) card.append(obsBlock);
    wrap.append(card);
    return wrap;
  }
  return null;
}

function setDialogError(errorOrText = "") {
  const errEl = $("dialogError");
  const detailsEl = $("dialogErrorDetails");
  if (!errorOrText) {
    errEl.textContent = "";
    if (detailsEl) {
      detailsEl.replaceChildren();
      detailsEl.hidden = true;
    }
    return;
  }
  const message =
    typeof errorOrText === "string"
      ? errorOrText
      : errorOrText?.message || String(errorOrText);
  errEl.textContent = message;
  if (detailsEl) {
    const detailsNode =
      typeof errorOrText === "object" ? buildErrorDetailsNode(errorOrText) : null;
    detailsEl.replaceChildren();
    if (detailsNode) {
      detailsEl.append(detailsNode);
      detailsEl.hidden = false;
    } else {
      detailsEl.hidden = true;
    }
  }
}

function showError(error) {
  status(error?.message || String(error), true, buildErrorDetailsNode(error));
}

async function api(command, params = {}) {
  const response = await fetch("/api", {
    method: "POST",
    credentials: "omit",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer " + token,
    },
    body: JSON.stringify({ command, params }),
  });
  const envelope = await response.json();
  if (!envelope.ok) {
    const hints = {
      VERSION_CONFLICT: "有同事刚更新了记录。关闭这个窗口，刷新后再操作。",
      STALE_ASSIGNMENT: "任务的执行人或会话已变更。刷新任务，核对当前派发。",
      STALE_POLICY: "任务约束已更新。请让当前工程师先取回最新要求再交付。",
      INDEPENDENT_REVIEW_REQUIRED: "请选择另一位工程师和另一段会话进行独立评审。",
      CAPACITY_EXCEEDED: "这位工程师的任务已满。可以选择其他工程师，或等待当前任务结束。",
      HOST_DISABLED: "此项目已禁用所选宿主",
      WORKSPACE_RUNTIME_BUSY: "存在尚未完结的运行票据，请先核对、唤醒或撤销下列阻塞票据后再试。",
      WORKSPACE_INACTIVE: "此项目已回退到旧模式，写入前请先在项目设置中重新激活工作区。",
      WORKDIR_CHANGED: "会话工作目录或 Git 边界已变更，请核实后重绑工作目录。",
      REQUEST_CONFLICT: "该请求 ID 已用于其他输入，请重新发起操作。",
      UNAUTHENTICATED: "请从启动 Crew 的终端重新打开工作台。",
    };
    const message =
      envelope.error?.code === "RECONCILE_REQUIRED"
        ? `需人工核对（RECONCILE_REQUIRED）：${envelope.error?.message || "请核实运行状态与当前观测"}`
        : hints[envelope.error?.code] || envelope.error?.message || "操作未完成";
    const error = new Error(message);
    error.code = envelope.error?.code;
    error.rawMessage = envelope.error?.message;
    if (envelope.error && "details" in envelope.error) {
      error.details = envelope.error.details;
    }
    throw error;
  }
  return envelope.result;
}

const projectParams = () => ({ project_id: state.project });
const choices = (rows, key, label) =>
  rows.map((row) => [row[key], row[label] || row[key]]);

function roleChoiceLabel(role) {
  const rt = state.runtimes.find((r) => r.installation_id === role.runtime_id);
  const parts = [groupName(role.group_name)];
  if (rt?.adapter) parts.push(rt.adapter);
  return `${role.display_name}（${parts.join(" · ")}）`;
}

function panel(title) {
  const node = el("section", null, "panel");
  const head = el("div", null, "panel-head");
  head.append(el("h2", title));
  const body = el("div", null, "panel-body");
  node.append(head, body);
  return { node, head, body };
}

function block(title, body) {
  const node = el("section", null, "detail-block");
  node.append(el("h3", title));
  if (body instanceof Node) node.append(body);
  else node.append(el("div", body, "body-copy"));
  return node;
}

function bulletList(items) {
  const list = el("ul", null, "bullet-list");
  for (const item of items) {
    if (item != null && item !== "") list.append(el("li", String(item)));
  }
  return list;
}

function facts(pairs) {
  const list = el("dl", null, "facts");
  for (const [label, value] of pairs) {
    if (value != null && value !== "")
      list.append(el("dt", label), el("dd", String(value)));
  }
  return list;
}

function field(form, spec) {
  if (spec.type === "checkbox") {
    const wrap = el("label", null, "check-field");
    const input = el("input");
    input.type = "checkbox";
    input.name = spec.key;
    input.value = spec.value != null ? String(spec.value) : "true";
    if (spec.checked) input.checked = true;
    if (spec.required) input.required = true;
    wrap.append(input, el("span", spec.label));
    form.append(wrap);
    return input;
  }
  const wrap = el("label", null, "field");
  wrap.append(el("span", spec.label));
  const input = el(
    spec.options ? "select" : spec.multiline ? "textarea" : "input",
  );
  input.name = spec.key;
  if (spec.options) {
    for (const opt of spec.options) {
      const [value, text] = Array.isArray(opt) ? opt : [opt, opt];
      input.add(new Option(text, value));
    }
  } else if (!spec.multiline) {
    input.type = spec.type || "text";
  }
  if (spec.value != null) input.value = String(spec.value);
  if (spec.placeholder) input.placeholder = spec.placeholder;
  if (spec.required) input.required = true;
  if (spec.readOnly) input.readOnly = true;
  if (spec.min != null) input.min = spec.min;
  wrap.append(input);
  form.append(wrap);
  return input;
}

let dialogPollTimer = null;

function stopDialogPoll() {
  if (dialogPollTimer) {
    clearInterval(dialogPollTimer);
    dialogPollTimer = null;
  }
}

function startDialogPoll(fn, ms = 3000) {
  stopDialogPoll();
  dialogPollTimer = setInterval(() => {
    if (!$("dialog").open) {
      stopDialogPoll();
      return;
    }
    Promise.resolve().then(fn).catch(() => {});
  }, ms);
}

function dialog(title, fields = [], save, options = {}) {
  stopDialogPoll();
  const form = $("dialogForm"),
    dlg = $("dialog"),
    fieldBox = $("fields");
  $("dialogTitle").textContent = title;
  setDialogError("");
  fieldBox.replaceChildren();
  if (options.intro) fieldBox.append(options.intro);
  for (const spec of fields) field(fieldBox, spec);
  if (options.extra) fieldBox.append(options.extra);
  const close = button(
    options.cancel || (save ? "取消" : "关闭"),
    () => dlg.close(),
  );
  const actions = $("dialogActions");
  actions.replaceChildren(close);
  if (save) {
    const submit = el(
      "button",
      options.submit || "保存",
      ["primary", options.submitClass || ""].filter(Boolean).join(" "),
    );
    submit.type = "submit";
    let submitting = false;
    const syncSubmit = () => {
      submit.disabled =
        submitting ||
        (typeof options.canSubmit === "function" ? !options.canSubmit() : false);
    };
    syncSubmit();
    fieldBox._submitButton = submit;
    fieldBox._syncSubmit = syncSubmit;
    actions.append(submit);
    let previousInput, requestId;
    form.onsubmit = async (event) => {
      event.preventDefault();
      if (
        submitting ||
        submit.disabled ||
        (typeof options.canSubmit === "function" && !options.canSubmit()) ||
        !form.reportValidity()
      )
        return;
      submitting = true;
      syncSubmit();
      setDialogError("");
      try {
        const values = Object.fromEntries(new FormData(form));
        const input = JSON.stringify(values, (_, value) =>
          value instanceof File
            ? [value.name, value.size, value.lastModified]
            : value,
        );
        if (input !== previousInput) {
          previousInput = input;
          requestId = crypto.randomUUID();
        }
        await save(values, requestId);
        dlg.close();
        await refresh();
        if (options.afterSave) await options.afterSave();
      } catch (error) {
        if (error?.code === "REQUEST_CONFLICT") {
          previousInput = undefined;
          requestId = undefined;
        }
        if (options.onError) options.onError(error);
        if (dlg.open) setDialogError(error);
        else showError(error);
      } finally {
        submitting = false;
        syncSubmit();
      }
    };
  } else form.onsubmit = (event) => event.preventDefault();
  if (!dlg.open) dlg.showModal();
  const initial = fieldBox.querySelector("input:not([readonly]), textarea:not([readonly]), select");
  if (initial && initial.getClientRects().length) initial.focus();
  return fieldBox;
}

function resetProjectState(projectId) {
  state.project = projectId;
  state.mobileListOpen = false;
  state.active = "";
  state.filter = "";
  state.search = "";
  state.roles = [];
  state.tasks = [];
  state.bindings = [];
  state.tickets = [];
  state.routes = null;
  state.taskDetails.clear();
  pendingReconcileRequests.clear();
  state.nextCursor = null;
  sessionStorage.setItem("crew-project", state.project);
}

function register() {
  dialog(
    "登记项目",
    [
      {
        key: "path",
        label: "项目目录",
        required: true,
        value: !state.project ? startDirectory : "",
        placeholder: "选择要协作的本机项目目录",
      },
      {
        key: "name",
        label: "项目名称（可选）",
        placeholder: "不填则使用目录名",
      },
    ],
    async (data) => {
      const saved = await api("project.register", data);
      resetProjectState(saved.project_id);
      await loadProjects();
    },
    { submit: "登记项目" },
  );
}

async function projectSettings() {
  if (!state.project) return register();
  const args = projectParams();
  const [mode, settings] = await Promise.all([
    api("workspace.status", args),
    api("task.settings", args),
  ]);
  const box = el("div");
  const active = mode.mode === "workspace";
  box.append(
    block(
      "宿主 Hook",
      active
        ? "已使用此项目工作区。"
        : "仍在使用旧入口。激活后，宿主 Hook 会把新事件写入此项目工作区。",
    ),
  );
  if (!active) {
    box.append(
      button("激活项目工作区", async () => {
        try {
          await api("workspace.activate", args);
          await projectSettings();
        } catch (error) {
          if (error.code === "MIGRATION_REQUIRED") {
            setDialogError(
              "检测到旧数据。请先用 crew workspace migrate --project-id " +
                args.project_id +
                " 预览，核对后按 CLI 指引导入，再激活。",
            );
          } else {
            setDialogError(error);
          }
        }
      }),
    );
  }
  box.append(el("p", "0 代表关闭此项目的压缩次数提醒。", "small"));
  dialog(
    "项目设置",
    [
      {
        key: "threshold",
        label: "每会话压缩提醒阈值",
        type: "number",
        min: 0,
        value: settings.threshold,
        required: true,
      },
    ],
    (data) =>
      api("task.settings", { ...args, threshold: Number(data.threshold) }),
    { extra: box },
  );
}

async function loadProjects() {
  state.projects = (await api("project.list")).items;
  if (!state.projects.some((p) => p.project_id === state.project)) {
    state.project = startDirectory ? "" : state.projects[0]?.project_id || "";
    state.taskDetails.clear();
  }
  const select = $("projects");
  select.replaceChildren();
  if (!state.projects.length) select.add(new Option("尚无项目", ""));
  else if (!state.project) select.add(new Option("选择已有项目", ""));
  for (const p of state.projects) select.add(new Option(p.name, p.project_id));
  select.value = state.project;
  select.setAttribute("aria-label", "当前项目");
}

function heading(view, title, subtitle, actions = []) {
  $("projectLabel").textContent =
    state.projects.find((p) => p.project_id === state.project)?.name ||
    "工作区";
  $("viewLabel").textContent = view;
  $("heading").textContent = title;
  $("subtitle").textContent = subtitle;
  $("topActions").replaceChildren(...actions);
}

function renderEmptyWorkspace() {
  heading(
    "工作区",
    "欢迎使用 Crew",
    state.projects.length ? "当前目录尚未登记。可以登记它，或从左侧选择已有项目。" : "先选择和工程师一起工作的项目目录。",
    [],
  );
  const welcome = panel("三步开始本地协作");
  const body = el("div", null, "onboarding");
  const steps = el("ol", null, "steps-list");
  steps.append(
    el("li", "选择本机项目目录，给团队建立工作区。"),
    el("li", "写下第一件想做的事，或者选一位工程师加入项目。"),
    el("li", "派给工程师，在同一处查看进展、评审和交付。"),
  );
  const actions = el("div", null, "actions");
  actions.append(button(state.projects.length ? "登记当前目录" : "登记第一个项目", register, "primary"));
  body.append(
    steps,
    actions,
  );
  welcome.body.append(body);
  $("content").replaceChildren(welcome.node);
}

async function probeRuntimesInline(afterProbe = null) {
  status("正在探测本机 CLI…");
  await api("runtime.list", { probe: true });
  await refresh(true);
  status("执行端探测完成");
  if (afterProbe) await afterProbe();
}

async function joinGlobalRoleDialog() {
  const others = state.projects.filter((p) => p.project_id !== state.project);
  if (!others.length)
    throw new Error("目前没有其他项目可引入跨项目角色。");
  const currentIds = new Set(state.roles.map((r) => r.role_id));
  const lists = await Promise.all(
    others.map((p) =>
      api("role.list", { project_id: p.project_id }).then((res) =>
        res.items.map((r) => ({ ...r, fromProject: p.name })),
      ),
    ),
  );
  const seen = new Map();
  for (const role of lists.flat()) {
    if (
      role.scope === "global" &&
      !currentIds.has(role.role_id) &&
      !seen.has(role.role_id)
    )
      seen.set(role.role_id, role);
  }
  const available = [...seen.values()];
  if (!available.length) {
    dialog(
      "引入跨项目角色",
      [],
      null,
      {
        extra: el(
          "p",
          "其他项目中暂时没有尚未加入本项目的跨项目角色。你可以在“角色”中新建一个适用范围为“可加入多个项目”的角色。",
          "body-copy",
        ),
      },
    );
    return;
  }
  dialog(
    "引入跨项目角色",
    [
      {
        key: "role_id",
        label: "选择要加入本项目的跨项目角色",
        options: available.map((r) => [
          r.role_id,
          `${r.display_name}（${groupName(r.group_name)} · 来自 ${r.fromProject}）`,
        ]),
        required: true,
      },
    ],
    (data) => api("role.join", { ...projectParams(), role_id: data.role_id }),
    { submit: "加入本项目" },
  );
}

async function refresh(quiet = false) {
  const serial = ++state.serial;
  if (!quiet) status();
  document.querySelectorAll("[data-view]").forEach((nav) => {
    if (nav.dataset.view === state.view)
      nav.setAttribute("aria-current", "page");
    else nav.removeAttribute("aria-current");
  });
  if (!state.project) {
    renderEmptyWorkspace();
    return;
  }
  if (state.view === "overview") return overview(serial);
  const p = projectParams();
  const [roles, runtime, bindings, workspaceMode, ticketList] = await Promise.all([
    api("role.list", p),
    api("runtime.list"),
    api("binding.list", p),
    api("workspace.status", p),
    api("session.ticket-list", p).catch(() => ({ tickets: [] })),
  ]);
  if (serial !== state.serial) return;
  state.workspaceMode = workspaceMode.mode;
  state.roles = roles.items;
  state.runtimes = runtime.items;
  state.bindings = bindings.items || [];
  state.tickets = ticketList.tickets || [];
  if (state.view === "roles") return renderRoles();
  if (state.view === "routes") {
    const routes = await api("route.list", p);
    if (serial === state.serial) {
      state.routes = routes;
      renderRoutes(routes);
    }
    return;
  }
  const response = await api("task.list", listParams());
  if (serial !== state.serial) return;
  state.tasks = response.items;
  state.nextCursor = response.next_cursor;
  const liveIds = new Set(state.tasks.map((t) => t.task_id));
  for (const cachedId of [...state.taskDetails.keys()]) {
    const cached = state.taskDetails.get(cachedId);
    const latest = state.tasks.find((t) => t.task_id === cachedId);
    if (!liveIds.has(cachedId) || !latest || cached.revision !== latest.revision)
      state.taskDetails.delete(cachedId);
  }
  if (!state.tasks.some((t) => taskId(t) === state.active)) state.active = "";
  await renderTasks();
}

async function overview(serial) {
  const projects = await Promise.all(
    state.projects.map(async (proj) => ({
      project: proj,
      tasks: (
        await api("task.list", {
          project_id: proj.project_id,
          limit: 5,
          read_only: true,
        })
      ).items,
    })),
  );
  if (serial !== state.serial) return;
  heading("全部项目", "全部项目", projects.length + " 个本机项目", [
    button("登记项目", register, "primary"),
  ]);
  $("projectLabel").textContent = "工作区";
  const container = $("content");
  container.replaceChildren();
  for (const { project, tasks } of projects) {
    const section = panel(project.name);
    section.body.className = "list";
    const select = async (id = "") => {
      resetProjectState(project.project_id);
      state.active = id;
      state.view = "tasks";
      $("projects").value = state.project;
      await refresh();
    };
    section.head.append(button("进入项目", () => select()));
    if (!tasks.length) section.body.append(el("p", "暂无任务", "empty"));
    for (const t of tasks) {
      const row = el("div", null, "item");
      const selectTask = button("", () => select(t.task_id), "item-main");
      selectTask.append(
        el("span", t.title || t.goal || t.task_id, "title"),
        el("span", "待行动 · " + nextName(t), "meta"),
      );
      row.append(
        selectTask,
        badge(t.phase),
        el("time", timeLabel(t.updated_at)),
      );
      section.body.append(row);
    }
    container.append(section.node);
  }
}

function avatar(role, fn, menu = true, meta = {}) {
  const name = role?.display_name || "未指派";
  const result = button([...name].slice(0, 1).join(""), fn, "avatar");
  const colorKey = role?.avatar_id || role?.role_id || "";
  result.dataset.tone = String(
    [...colorKey].reduce((n, char) => n + char.codePointAt(0), 0) % 4,
  );
  if (role?.avatar_id && avatarGlyphs[role.avatar_id])
    result.textContent = avatarGlyphs[role.avatar_id];
  if (
    typeof role?.avatar_url === "string" &&
    /^data:image\/(png|jpeg);base64,/.test(role.avatar_url)
  ) {
    const image = el("img");
    image.src = role.avatar_url;
    image.alt = "";
    result.replaceChildren(image);
  }
  const tag = meta.tag ? `（${meta.tag}）` : "";
  result.title = menu
    ? `${name}${tag} · 点击打开会话，右键或 Shift+F10 打开角色设置`
    : `${name}${tag} · 角色设置`;
  result.setAttribute(
    "aria-label",
    menu ? `${name}${tag} · 打开会话` : `${name}${tag} · 角色设置`,
  );
  if (menu && role) {
    const settings = (event) => {
      event.preventDefault();
      editRole(role).catch(showError);
    };
    result.addEventListener("contextmenu", settings);
    result.addEventListener("keydown", (event) => {
      if (
        event.key === "ContextMenu" ||
        (event.shiftKey && event.key === "F10")
      )
        settings(event);
    });
  }
  return result;
}

const avatarGlyphs = {
  compass: "✥",
  orbit: "⊙",
  leaf: "❧",
  comet: "☄",
  wave: "≈",
  ember: "✦",
  peak: "▲",
  moon: "☾",
};

function badge(phase) {
  const node = el("span", statusLabel(phase), "badge");
  node.dataset.phase = phase || "";
  if (phase) node.title = phase;
  if (/work|running|implement|active/.test(phase))
    node.classList.add("running");
  else if (/reconcile|changes_requested|changes_needed|fail/.test(phase))
    node.classList.add("danger");
  else if (/wait|review|block|pause|pending|cancel/.test(phase))
    node.classList.add("waiting");
  return node;
}

function activeAttempt(task) {
  return (
    task?.active_attempt ||
    task?.attempts?.find((a) => a.attempt_id === task.active_attempt_id) ||
    null
  );
}

function primaryAttempt(task) {
  const attempts = task?.attempts || [];
  if (!attempts.length) return task?.display_attempt || null;
  const active = activeAttempt(task);
  if (active) return active;
  if (
    [
      "waiting_acceptance",
      "awaiting_acceptance",
      "ready",
      "completed",
      "done",
      "changes_requested",
      "changes_needed",
    ].includes(task.phase)
  ) {
    const reviewForDelivery = task.deliverable_id
      ? [...attempts]
          .reverse()
          .find(
            (a) =>
              a.stage === "review" && a.delivery_target === task.deliverable_id,
          )
      : null;
    if (reviewForDelivery) return reviewForDelivery;
    const latestReview = [...attempts]
      .reverse()
      .find((a) => a.stage === "review");
    if (latestReview) return latestReview;
  }
  if (task.deliverable_id) {
    const latestImpl = [...attempts]
      .reverse()
      .find(
        (a) => a.stage === "implementation" && a.status === "delivered",
      );
    if (latestImpl) return latestImpl;
  }
  return attempts[attempts.length - 1];
}

function primaryAvatarTarget(task) {
  const full = state.taskDetails.get(task.task_id) || task;
  const attempt = primaryAttempt(full);
  if (attempt) {
    const role = roleLookup(attempt.role_id, full);
    if (role) {
      const stage = stageLabels[attempt.stage] || "执行";
      const tag =
        full.active_attempt_id === attempt.attempt_id
          ? `${stage}中`
          : `${stage}会话`;
      return { role, attempt, tag };
    }
  }
  if (full.next_actor?.kind === "role" && full.next_actor.id) {
    const role = roleLookup(full.next_actor.id, full);
    if (role) return { role, attempt: null, tag: "待行动" };
  }
  if (
    full.deliverable_id ||
    ["waiting_acceptance", "awaiting_acceptance", "ready", "completed"].includes(
      full.phase,
    )
  ) {
    const nonCoordinator = (full.participants || [])
      .map((p) => roleLookup(p.role_id, full))
      .find(
        (r) =>
          r &&
          r.role_id !== full.accountable_role_id &&
          r.group_name !== "coordination",
      );
    if (nonCoordinator)
      return { role: nonCoordinator, attempt: null, tag: "执行角色" };
  }
  const owner = roleLookup(full.accountable_role_id, full);
  if (owner) return { role: owner, attempt: null, tag: "负责人" };
  return null;
}

function nextName(task) {
  if (CLOSED_PHASES.has(task.phase)) return "已结束";
  const actor = task.next_actor;
  if (actor?.kind === "user") {
    if (
      ["waiting_acceptance", "awaiting_acceptance", "ready"].includes(
        task.phase,
      )
    )
      return "你（待签收）";
    if (task.phase === "todo") return "你（待安排）";
    if (task.phase === "paused") return "你（已暂停）";
    if (task.phase === "changes_requested") return "你（待安排修订）";
    if (task.phase === "needs_reconcile") return "你（待核对）";
    return "你";
  }
  const name = roleName(
    actor?.id || task.next_actor_id || task.accountable_role_id,
    task,
  );
  if (task.phase === "reviewing") return `${name}（评审中）`;
  if (task.phase === "working") return `${name}（实施中）`;
  if (task.phase === "waiting_review") return `${name}（待安排评审）`;
  if (task.phase === "changes_requested") return `${name}（待安排修订）`;
  if (task.phase === "needs_reconcile") return `${name}（待核对）`;
  if (task.phase === "dispatch_pending") return `${name}（待派发确认）`;
  return name;
}

function nextHeadline(task) {
  const actor = task.next_actor;
  const actorRole = actor?.id ? roleName(actor.id, task) : "";
  if (["completed", "done"].includes(task.phase))
    return "任务已完成";
  if (task.phase === "cancelled") return "任务已取消";
  if (["waiting_acceptance", "awaiting_acceptance", "ready"].includes(task.phase))
    return "请核对本次交付";
  if (task.phase === "needs_reconcile")
    return task.reconcile_target === "legacy_import"
      ? "下一步：核对迁入的旧运行，确认旧宿主已停止后再安排后续派发"
      : "下一步：核对宿主运行状态后再决定继续或重派";
  if (task.phase === "cancelling")
    return "已请求取消，等待确认宿主运行已停止";
  if (task.phase === "reviewing")
    return `当前由 ${actorRole || "评审角色"} 独立评审中`;
  if (task.phase === "working")
    return `当前由 ${actorRole || "执行角色"} 实施中`;
  if (task.phase === "waiting_review")
    return `实施已交付，下一步由 ${actorRole || "你"} 派发独立评审`;
  if (task.phase === "changes_requested")
    return `已退回修改，下一步由 ${actorRole || "你"} 安排修订`;
  if (task.phase === "dispatch_pending")
    return `已派发给 ${actorRole || "执行角色"}，等待宿主开始回执`;
  if (task.phase === "paused")
    return actor?.kind === "user"
      ? "任务已暂停，等你决定何时恢复"
      : `任务已暂停，待 ${actorRole} 跟进恢复`;
  if (actor?.kind === "user")
    return "下一步：选择合适角色并派发任务";
  return `下一步：由 ${actorRole || "负责人"} 安排派发`;
}

async function createTask() {
  if (!state.routes && state.project) {
    state.routes = await api("route.list", projectParams()).catch(() => null);
  }
  const extra = el("div");
  if (!state.roles.length) {
    const hint = el("div", null, "inline-hint");
    hint.append(
      el("span", "可以先写下任务，创建后再添加负责这件事的工程师。"),
    );
    extra.append(hint);
  }
  const advanced = el("details", null, "advanced");
  advanced.append(el("summary", "高级选项（工作流、完成方式、验收条件与范围）"));
  const customTypeWrap = el("div");
  customTypeWrap.hidden = true;
  field(customTypeWrap, {
    key: "custom_type",
    label: "自定义任务类型标识",
    placeholder: "例如 docs_sync 或路由表中的类型名",
  });
  field(advanced, {
    key: "workflow",
    label: "工作流",
    options: [
      ["independent_review", "独立评审（默认：实施后由独立角色复核）"],
      ["simple", "简单修复（单人交付）"],
      ["consultation", "咨询（直接交付结论）"],
    ],
  });
  field(advanced, {
    key: "acceptance_mode",
    label: "完成方式",
    options: [
      ["", "按工作流默认"],
      ["human", "人工签收"],
      ["auto", "交付或独立评审通过后完成"],
    ],
  });
  field(advanced, {
    key: "acceptance",
    label: "验收条件（每行一项，可选）",
    multiline: true,
    placeholder: "例如：主流程与单测均通过",
  });
  field(advanced, {
    key: "allowed_paths",
    label: "允许修改的路径（每行一条，可选）",
    multiline: true,
    placeholder: "例如：crew/web/",
  });
  extra.append(customTypeWrap, advanced);

  const typeOptions = [...taskTypePresets];
  const knownTypes = new Set(typeOptions.map(([v]) => v));
  for (const r of state.routes?.items || []) {
    if (r.type && !knownTypes.has(r.type)) {
      knownTypes.add(r.type);
      typeOptions.push([r.type, `${r.label || r.type}（${r.type}）`]);
    }
  }
  typeOptions.push(["__custom__", "其他自定义类型…"]);

  const fields = dialog(
    "新建任务",
    [
      {
        key: "title",
        label: "要做什么",
        required: true,
        placeholder: "用日常语言写下这件事，例如：复核本地发布清单",
      },
      {
        key: "goal",
        label: "补充说明（可选）",
        multiline: true,
        placeholder: "写明背景、边界或预期结果；不填默认与上方内容相同",
      },
      {
        key: "type_preset",
        label: "工作类型",
        options: typeOptions,
        value: "backend_fix",
      },
      {
        key: "accountable_role_id",
        label: "负责人（可选）",
        options: [
          ["", state.roles.length ? "暂不指定（待我安排）" : "待指派（尚未创建角色）"],
          ...state.roles.map((r) => [r.role_id, roleChoiceLabel(r)]),
        ],
      },
    ],
    async (data, requestId) => {
      const resolvedType =
        data.type_preset === "__custom__"
          ? (data.custom_type || "").trim()
          : data.type_preset;
      if (!resolvedType) throw new Error("请填写自定义任务类型标识。");
      const payload = {
        ...projectParams(),
        title: data.title.trim(),
        goal: (data.goal || "").trim() || data.title.trim(),
        type: resolvedType,
        workflow: data.workflow || "independent_review",
        acceptance: lines(data.acceptance),
        request_id: requestId,
      };
      if (data.accountable_role_id)
        payload.accountable_role_id = data.accountable_role_id;
      if (data.acceptance_mode === "human") payload.acceptance_mode = "human";
      else if (data.acceptance_mode === "auto")
        payload.acceptance_mode =
          payload.workflow === "independent_review" ? "review" : "delivery";
      const allowedPaths = lines(data.allowed_paths);
      if (allowedPaths.length) payload.scope = { allowed_paths: allowedPaths };
      const result = await api("task.create", payload);
      state.active = result.task_id;
      state.filter = "";
    },
    { extra, submit: "创建任务" },
  );

  const presetSelect = fields.querySelector("[name=type_preset]");
  const customInput = fields.querySelector("[name=custom_type]");
  presetSelect.addEventListener("change", () => {
    const custom = presetSelect.value === "__custom__";
    customTypeWrap.hidden = !custom;
    customInput.required = custom;
    if (custom) customInput.focus();
  });
}

function chooseDefaultTask(rows) {
  if (!rows.length) return "";
  const mine = rows.find(
    (t) =>
      t.next_actor?.kind === "user" &&
      ["waiting_acceptance", "awaiting_acceptance", "ready"].includes(t.phase),
  );
  if (mine) return mine.task_id;
  const anyMine = rows.find((t) => t.next_actor?.kind === "user");
  if (anyMine) return anyMine.task_id;
  const reconcile = rows.find((t) =>
    ["needs_reconcile", "reconcile_required"].includes(t.phase),
  );
  if (reconcile) return reconcile.task_id;
  const open = rows.find((t) => !CLOSED_PHASES.has(t.phase));
  return (open || rows[0]).task_id;
}

function renderEmptyProjectTasks() {
  const onboarding = panel("开始第一件事");
  const body = el("div", null, "onboarding");
  body.append(
    el(
      "p",
      "这个项目还没有任务。你可以直接用日常语言记下第一件事，也可以先准备好项目成员和本机 CLI。",
    ),
  );
  const setupFacts = [];
  setupFacts.push([
    "项目成员",
    state.roles.length
      ? `${state.roles.length} 位已就绪（${state.roles.map((r) => r.display_name).join("、")}）`
      : "尚未添加成员（可以先记下任务，或现在添加协调/执行角色）",
  ]);
  setupFacts.push([
    "本机执行端",
    state.runtimes.length
      ? `${state.runtimes.length} 个可用（${[...new Set(state.runtimes.map((r) => r.adapter))].join("、")}）`
      : "尚未探测本机 CLI（Codex / agy / Claude Code）",
  ]);
  body.append(facts(setupFacts));
  const actions = el("div", null, "actions");
  actions.append(button("＋ 写下第一件事", createTask, "primary"));
  if (!state.roles.length) {
    actions.append(button("＋ 添加项目角色", () => editRole()));
    if (state.projects.length > 1)
      actions.append(button("引入跨项目角色", joinGlobalRoleDialog));
  } else {
    actions.append(
      button("管理角色", () => {
        state.view = "roles";
        return refresh();
      }),
    );
  }
  if (!state.runtimes.length) {
    actions.append(button("探测本机执行端", () => probeRuntimesInline()));
  }
  body.append(actions);
  if (state.workspaceMode !== "workspace") {
    const setup = el("div", null, "inline-hint");
    setup.append(el("span", "要接收 Codex 或 Claude 的宿主事件，请先在项目设置中启用工作区。"),
      button("项目设置", projectSettings));
    body.append(setup);
  }
  if (state.tickets.length) {
    const ticketHint = el("div", null, "inline-hint");
    ticketHint.append(
      el("span", `当前项目有 ${state.tickets.length} 张待处理运行票据。`),
      button("查看运行票据", () => openTicketListDialog()),
    );
    body.append(ticketHint);
  }
  onboarding.body.append(body);
  $("content").replaceChildren(onboarding.node);
}

function updateTaskHeading() {
  const loaded = state.tasks.length;
  const countLabel =
    loaded + (state.nextCursor != null ? "⁺（已加载，还有更多）" : "");
  const ticketBtn = button(
    state.tickets.length ? `运行票据（${state.tickets.length}）` : "运行票据",
    () => openTicketListDialog(),
  );
  heading(
    "任务",
    "项目任务",
    (state.filter || state.search ? "匹配 " : "") + countLabel + " 项任务 · " + state.roles.length + " 位角色",
    [ticketBtn, button("刷新", refresh), button("＋ 新建任务", createTask, "primary")],
  );
}

async function renderTasks() {
  updateTaskHeading();
  if (!state.tasks.length && !state.filter && !state.search) {
    renderEmptyProjectTasks();
    return;
  }
  const toolbar = el("div", null, "toolbar"),
    filters = el("div", null, "filters");
  const filterEntries = [["", "全部"], ...Object.entries(attentionFilters)];
  for (const [id, name] of filterEntries) {
    const b = button(name, async () => {
      clearTimeout(searchTimer);
      state.filter = id;
      await refresh(true);
    });
    b.setAttribute("aria-pressed", String(state.filter === id));
    filters.append(b);
  }
  const search = el("input");
  search.type = "search";
  search.id = "taskSearch";
  search.placeholder = "查找任务、角色或进展";
  search.setAttribute("aria-label", "查找任务");
  search.value = state.search;
  search.addEventListener("input", () => {
    state.search = search.value;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => refresh(true).catch(showError), 220);
  });
  toolbar.append(filters, search);
  const board = el("div", null, "split"),
    listPanel = panel("任务列表"),
    detail = panel("任务详情");
  listPanel.body.className = "list";
  const list = listPanel.body;

  function fillList() {
    list.replaceChildren();
    const rows = state.tasks;
    if (!rows.length) {
      const emptyBox = el("div", null, "empty");
      emptyBox.append(
        el(
          "p",
          state.nextCursor != null
            ? "当前已加载的任务中没有匹配项，可清除筛选或继续加载更多任务。"
            : "当前筛选条件下没有匹配任务。",
        ),
      );
      if (state.filter || state.search) {
        const actions = el("div", null, "actions");
        actions.append(
          button("查看全部任务", () => {
            state.filter = "";
            state.search = "";
            return refresh(true);
          }),
        );
        emptyBox.append(actions);
      }
      list.append(emptyBox);
    }
    for (const t of rows) {
      const full = state.taskDetails.get(t.task_id) || t;
      const row = el(
        "div",
        null,
        "item" + (state.active === t.task_id ? " active" : ""),
      );
      const select = button(
        "",
        () => {
          state.active = t.task_id;
          if (state.mobileListOpen) {
            state.mobileListOpen = false;
            return renderTasks();
          }
          fillList();
          return loadDetail(detail, t.task_id);
        },
        "item-main",
      );
      select.append(
        el("span", t.title || t.goal || t.task_id, "title"),
        el("span", "待行动 · " + nextName(full), "meta"),
      );
      if (t.summary && t.summary !== t.title) {
        select.append(el("span", t.summary, "item-snippet"));
      }
      const target = primaryAvatarTarget(full);
      if (target) {
        row.append(
          avatar(
            target.role,
            () =>
              openSession(
                t.task_id,
                target.role.role_id,
                target.attempt?.attempt_id,
              ),
            true,
            { tag: target.tag },
          ),
        );
      }
      row.append(select, badge(t.phase));
      if (target) {
        const menuBtn = button("⋯", () => editRole(target.role), "icon-btn");
        menuBtn.title = `${target.role.display_name} · 角色设置`;
        menuBtn.setAttribute(
          "aria-label",
          `${target.role.display_name} · 角色设置`,
        );
        row.append(menuBtn);
      }
      list.append(row);
    }
    if (state.nextCursor != null) {
      const footer = el("div", null, "item");
      const more = button("加载更多任务", async () => {
        more.disabled = true;
        const serial = state.serial;
        try {
          const page = await api("task.list", {
            ...listParams(),
            after: state.nextCursor,
          });
          if (serial !== state.serial) return;
          const ids = new Set(state.tasks.map((t) => t.task_id));
          state.tasks.push(...page.items.filter((t) => !ids.has(t.task_id)));
          state.nextCursor = page.next_cursor;
          await renderTasks();
        } finally {
          more.disabled = false;
        }
      });
      footer.append(more, el("span", `已加载 ${state.tasks.length} 项`, "small"));
      list.append(footer);
    }
    return rows;
  }

  const rows = fillList();
  if (rows.length && (!state.active || !rows.some((r) => r.task_id === state.active))) {
    state.active = chooseDefaultTask(rows);
    fillList();
  }
  const listToggle = button(state.mobileListOpen ? "收起任务列表" : "选择任务（" + rows.length + (state.nextCursor == null ? "" : "+") + "）", () => {
    state.mobileListOpen = !state.mobileListOpen;
    return renderTasks();
  }, "mobile-list-toggle");
  listPanel.node.id = "taskListPanel";
  listToggle.setAttribute("aria-controls", "taskListPanel");
  listToggle.setAttribute("aria-expanded", String(state.mobileListOpen || !state.active));
  if (state.active && !state.mobileListOpen) listPanel.node.classList.add("mobile-collapsed");
  if (rows.length) board.append(listToggle);
  board.append(listPanel.node, detail.node);
  const restoreSearch = document.activeElement?.id === "taskSearch";
  $("content").replaceChildren(toolbar, board);
  if (restoreSearch) {
    search.focus();
    search.setSelectionRange(search.value.length, search.value.length);
  }

  if (state.active) {
    await loadDetail(detail, state.active);
    if (list.isConnected) fillList();
  } else {
    detail.body.append(
      el("p", "当前筛选暂无任务，切换筛选条件或新建任务后即可查看详情。", "muted"),
    );
  }


}

function lines(text) {
  return (text || "")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

function ticketStateBadge(value) {
  const raw = value || "unknown";
  const node = el("span", `${ticketStateLabel(raw)}（${raw}）`, "badge");
  node.dataset.ticketState = raw;
  if (["running", "bound", "finished"].includes(raw)) node.classList.add("running");
  else if (["unknown", "failed"].includes(raw)) node.classList.add("danger");
  else if (["reserved", "worker_requested", "open_requested", "claimed", "opened", "awaiting_receipt"].includes(raw))
    node.classList.add("waiting");
  return node;
}

function describeOpenEntry(ticket) {
  const legacyOpened = isLegacyOpenedTicket(ticket);
  const windowRequested = Boolean(ticket?.window_requested_at);
  const openRequested =
    ticket?.state === "open_requested" || ticket?.action === "open_requested";
  const entered =
    Boolean(ticket?.authorized_at) ||
    (ticket?.action === "resume" && ticket?.executed === true);
  const focused = ticket?.action === "focus" && ticket?.executed === true;

  let windowStatus;
  if (windowRequested) {
    windowStatus = `已请求开窗（${timeLabel(ticket.window_requested_at)}）`;
  } else if (openRequested) {
    windowStatus = "已提交桌面开窗请求（等待终端启动器）";
  } else if (legacyOpened) {
    windowStatus = ticket?.terminal
      ? `旧版打开记录（已记录终端：${ticket.terminal}）`
      : "旧版打开记录（未记录终端 TTY）";
  } else if (ticket?.channel === "current") {
    windowStatus = "当前终端通道（无需另开桌面窗口）";
  } else {
    windowStatus = "未请求桌面开窗";
  }

  let enteredStatus;
  if (focused) {
    enteredStatus = "已聚焦既有终端窗口";
  } else if (ticket?.authorized_at) {
    enteredStatus = `已实际授权并进入原生会话（${timeLabel(ticket.authorized_at)}）`;
  } else if (entered) {
    enteredStatus = "已实际进入原生会话";
  } else if (legacyOpened) {
    enteredStatus = "旧版打开占用（opened），需核实原终端已关闭且原生会话已停止";
  } else if (ticket?.state === "claimed") {
    enteredStatus = "终端已认领票据，尚未完成最终授权进入";
  } else if (ticket?.state === "not_started") {
    enteredStatus = "未实际进入（未启动 / 已撤销）";
  } else if (ticket?.state === "unknown") {
    enteredStatus = "进入或退出结果未确认（需人工核对）";
  } else {
    enteredStatus = "尚未确认实际进入原生会话";
  }

  let summaryNote = "";
  if (focused) {
    summaryNote = "已聚焦到原生会话所在的终端窗口。";
  } else if (entered) {
    summaryNote =
      "已实际进入原生会话（区别于仅请求开窗：终端已认领票据并获得最终执行授权）。";
  } else if (legacyOpened) {
    summaryNote =
      "旧版打开记录处于已打开占用（opened），此状态只允许核实后提交 stopped；仅观察不到窗口时请保留占用。";
  } else if (windowRequested || openRequested) {
    summaryNote =
      "当前仅处于「已请求开窗」阶段，尚未确认实际进入原生会话（consumed_at / authorized_at 尚未记录）。请通过只读票据状态查询确认是否已实际进入。";
  } else if (ticket?.state === "reserved") {
    summaryNote = "当前已预留开窗票据，尚未发起开窗请求，也未实际进入原生会话。";
  } else if (ticket?.state === "claimed") {
    summaryNote = "交互终端已认领票据，尚未完成进入原生会话的最终授权。";
  } else if (ticket?.state === "not_started") {
    summaryNote = "开窗票据未实际进入原生会话即已结束（未启动或已撤销）。";
  } else if (ticket?.state === "unknown") {
    summaryNote = "开窗票据状态未确认，请先核实原终端再做人工核对。";
  }
  return { windowStatus, enteredStatus, summaryNote };
}

function renderTicketFacts(ticket, knownNativeId = "", knownInstallationId = "") {
  const wrap = el("div");
  const nativeId = ticket.native_id || knownNativeId || "";
  const installationId = ticket.installation_id || knownInstallationId || "";
  const sessionText = ticket.session_id
    ? nativeId
      ? `${ticket.session_id}（原生 ID：${nativeId}）`
      : ticket.session_id
    : "无（尚未绑定会话）";
  const pairs = [
    ["项目", projectDisplayName(ticket.project_id || state.project)],
    ["票种", `${ticketKindLabel(ticket.kind)}（${ticket.kind}）`],
    [ticket.legacy ? "原票号" : "精确票号", ticket.ticket_id],
    ["会话", sessionText],
    ["精确安装 ID（installation_id）", installationId || null],
    ["原生会话 ID（native_id）", nativeId || null],
    ["当前状态", `${ticketStateLabel(ticket.state)}（${ticket.state}）`],
    ["当前 revision", ticket.revision != null ? String(ticket.revision) : "—"],
    ["唤醒代数（wake_gen）", ticket.wake_gen != null ? String(ticket.wake_gen) : null],
    ["旧版记录", ticket.legacy ? "是（legacy=true）" : null],
    ["已记录原终端（terminal）", ticket.terminal || null],
  ];
  let openNote = "";
  if (ticket.kind === "open") {
    const entry = describeOpenEntry(ticket);
    pairs.push(
      [
        "打开通道",
        ticket.channel === "desktop"
          ? "桌面终端（desktop）"
          : ticket.channel === "current"
            ? "当前终端（current）"
            : ticket.channel,
      ],
      ["开窗请求状态", entry.windowStatus],
      ["实际进入状态", entry.enteredStatus],
    );
    openNote = entry.summaryNote;
  }
  const ticketReason =
    ticket.detail ||
    (ticket.reason && ticket.reason !== ticket.state ? ticket.reason : null);
  pairs.push(
    ["消费时间（consumed_at）", timeLabel(ticket.consumed_at)],
    ["授权时间（authorized_at）", timeLabel(ticket.authorized_at)],
    ["完成时间（finished_at）", timeLabel(ticket.finished_at)],
    ["错误码", ticket.error_code],
    ["原因 / 说明", ticketReason],
  );
  if (ticket.error_code === "RECONCILE_REQUIRED") {
    const reconcileReason = ticketReason || "需核实后继续处理";
    wrap.append(
      el(
        "div",
        `RECONCILE_REQUIRED：${reconcileReason}`,
        "callout-warn",
      ),
    );
  }
  wrap.append(facts(pairs));
  if (openNote) {
    wrap.append(el("p", openNote, "ticket-meta-note"));
  }
  const obsBlock = renderObservations(
    ticket.observations,
    "进程观测（只读）",
    ticket.error_code === "RECONCILE_REQUIRED",
  );
  if (obsBlock) wrap.append(obsBlock);
  return wrap;
}

async function lookupKnownSession(projectId, sessionId) {
  if (!sessionId) return null;
  try {
    const res = await api("session.list", { project_id: projectId });
    return (res.items || []).find((s) => s.session_id === sessionId) || null;
  } catch {
    return null;
  }
}

async function openTicketListDialog(projectId = state.project) {
  const pid = projectId || state.project;
  if (!pid) return;
  let pollingBusy = false;
  const wrap = el("div");
  const headBar = el("div", null, "actions");
  const listBox = el("div", null, "ticket-list");
  const infoLine = el(
    "p",
    "此视图仅通过 session.ticket-list 只读查询待处理票据，不触发任何写操作或启动动作。",
    "small",
  );
  wrap.append(infoLine, headBar, listBox);

  const renderRows = (tickets) => {
    listBox.replaceChildren();
    if (pid === state.project) state.tickets = tickets;
    if (!tickets.length) {
      listBox.append(el("p", "当前项目没有待处理的运行票据。", "muted"));
      return;
    }
    for (const t of tickets) {
      const card = el("div", null, "ticket-card");
      const head = el("div", null, "ticket-card-head");
      head.append(
        el("strong", `${ticketKindLabel(t.kind)}（${t.kind}） · ${t.ticket_id}`),
        ticketStateBadge(t.state),
      );
      const cardPairs = [
        ["项目", projectDisplayName(t.project_id || pid)],
        [t.legacy ? "原票号" : "精确票号", t.ticket_id],
        ["已知会话", t.session_id || "无（尚未绑定会话）"],
        ["revision", String(t.revision ?? 0)],
      ];
      if (t.terminal) cardPairs.push(["已记录终端", t.terminal]);
      if (t.kind === "open") {
        const entry = describeOpenEntry(t);
        cardPairs.push(
          ["开窗请求", entry.windowStatus],
          ["实际进入", entry.enteredStatus],
        );
      }
      if (t.error_code === "RECONCILE_REQUIRED") {
        cardPairs.push(["错误码", "RECONCILE_REQUIRED"]);
      }
      const cardReason =
        t.detail || (t.reason && t.reason !== t.state ? t.reason : null);
      if (cardReason) cardPairs.push(["原因 / 说明", cardReason]);
      const obsSummary = formatObservationsSummary(t.observations);
      if (obsSummary) cardPairs.push(["当前观测", obsSummary]);
      card.append(head, facts(cardPairs));
      const acts = el("div", null, "actions");
      acts.append(
        button("查看状态", () =>
          openTicketDialog({ ...t, project_id: t.project_id || pid }),
        ),
      );
      const allowed = t.actions || [];
      if (allowed.includes("wake")) {
        acts.append(
          button("唤醒", () =>
            openTicketWakeDialog({ ...t, project_id: t.project_id || pid }),
          ),
        );
      }
      if (allowed.includes("cancel")) {
        acts.append(
          button("撤销", () =>
            openTicketCancelDialog({ ...t, project_id: t.project_id || pid }),
          ),
        );
      }
      if (allowed.includes("reconcile")) {
        acts.append(
          button(
            "人工核对",
            () =>
              openTicketReconcileDialog({
                ...t,
                project_id: t.project_id || pid,
              }),
            "primary",
          ),
        );
      }
      card.append(acts);
      listBox.append(card);
    }
  };

  const fetchList = async () => {
    if (pollingBusy || !listBox.isConnected) return;
    pollingBusy = true;
    try {
      const res = await api("session.ticket-list", { project_id: pid });
      if (!listBox.isConnected) return;
      renderRows(res.tickets || []);
    } finally {
      pollingBusy = false;
    }
  };

  headBar.append(
    button("刷新列表（只读）", async () => {
      await fetchList();
    }),
  );

  const initial = await api("session.ticket-list", { project_id: pid });
  renderRows(initial.tickets || []);
  dialog("项目运行票据", [], null, { extra: wrap });
  startDialogPoll(fetchList, 4000);
}

async function openTicketDialog(ticketRef) {
  const pid = ticketRef.project_id || state.project;
  const kind = ticketRef.kind;
  const ticketId = ticketRef.ticket_id || ticketRef.open_id || ticketRef.start_id;
  if (!pid || !kind || !ticketId) {
    throw new Error("缺少项目、票种或精确票号，无法查询票据状态。");
  }
  const wrap = el("div");
  const bodyBox = el("div");
  const actionBar = el("div", null, "actions");
  wrap.append(
    el(
      "p",
      "轮询与状态刷新仅调用只读 session.ticket-status，缓存查询始终只读。",
      "small",
    ),
    bodyBox,
    actionBar,
  );

  let current = null;
  let knownSession = null;
  let busy = false;

  const renderCurrent = () => {
    bodyBox.replaceChildren(
      renderTicketFacts(
        current,
        knownSession?.native_id || "",
        knownSession?.installation_id || "",
      ),
    );
    actionBar.replaceChildren();
    actionBar.append(
      button("刷新状态（只读）", async () => {
        await pollStatus();
      }),
      button("全部运行票据", () => openTicketListDialog(pid)),
    );
    const allowed = current.actions || [];
    if (allowed.includes("wake")) {
      actionBar.append(
        button("唤醒（wake）", () => openTicketWakeDialog(current)),
      );
    }
    if (allowed.includes("cancel")) {
      actionBar.append(
        button("撤销（cancel）", () => openTicketCancelDialog(current)),
      );
    }
    if (allowed.includes("reconcile")) {
      actionBar.append(
        button(
          "人工核对（reconcile）",
          () => openTicketReconcileDialog(current),
          "primary",
        ),
      );
    }
    if (current.session_id) {
      actionBar.append(
        button("重绑工作目录", async () => {
          const sess =
            knownSession && knownSession.session_id === current.session_id
              ? knownSession
              : await lookupKnownSession(pid, current.session_id);
          if (!sess) throw new Error("未找到该会话记录，请刷新后重试。");
          knownSession = sess;
          await rebindSessionDialog(sess, pid);
        }),
      );
    }
  };

  const pollStatus = async () => {
    if (busy || !bodyBox.isConnected) return;
    busy = true;
    try {
      const latest = await api(
        "session.ticket-status",
        ticketStatusParams(
          {
            project_id: pid,
            kind,
            ticket_id: ticketId,
            session_id: current?.session_id || ticketRef.session_id,
          },
          pid,
        ),
      );
      if (!bodyBox.isConnected) return;
      current = latest;
      renderCurrent();
      if (current.finished_at) stopDialogPoll();
    } catch (error) {
      if (error?.code === "NOT_FOUND") stopDialogPoll();
      else throw error;
    } finally {
      busy = false;
    }
  };

  current = await api(
    "session.ticket-status",
    ticketStatusParams(
      {
        project_id: pid,
        kind,
        ticket_id: ticketId,
        session_id: ticketRef.session_id,
      },
      pid,
    ),
  );
  if (current.session_id) {
    knownSession = await lookupKnownSession(pid, current.session_id);
  }
  renderCurrent();
  dialog("运行票据状态", [], null, { extra: wrap });
  if (!current.finished_at) {
    startDialogPoll(pollStatus, 3000);
  }
}

async function openTicketWakeDialog(ticketRef) {
  const pid = ticketRef.project_id || state.project;
  const fresh = await api(
    "session.ticket-status",
    ticketStatusParams(ticketRef, pid),
  );
  if (fresh.finished_at) {
    return openTicketDialog(fresh);
  }
  const knownSession = fresh.session_id
    ? await lookupKnownSession(pid, fresh.session_id)
    : null;
  const intro = el("div");
  intro.append(
    block(
      "待唤醒票据信息",
      renderTicketFacts(
        fresh,
        knownSession?.native_id || "",
        knownSession?.installation_id || "",
      ),
    ),
    el(
      "p",
      "唤醒仅对尚未消费的非 open 票据生效，将提交 expected_revision 与独立 request_id。",
      "small",
    ),
  );
  let updated = null;
  dialog(
    "唤醒运行票据",
    [],
    async (_data, requestId) => {
      const payload = {
        project_id: fresh.project_id || pid,
        kind: fresh.kind,
        ticket_id: fresh.ticket_id,
        expected_revision: Number(fresh.revision),
        request_id: requestId,
      };
      if (fresh.session_id) payload.session_id = fresh.session_id;
      updated = await api("session.ticket-wake", payload);
    },
    {
      intro,
      submit: "确认唤醒",
      afterSave: async () => {
        status(`已唤醒票据 ${fresh.ticket_id}（新 revision：${updated?.revision ?? ""}）`);
        if (updated) await openTicketDialog(updated);
      },
    },
  );
}

async function openTicketCancelDialog(ticketRef) {
  const pid = ticketRef.project_id || state.project;
  const fresh = await api(
    "session.ticket-status",
    ticketStatusParams(ticketRef, pid),
  );
  if (fresh.finished_at) {
    return openTicketDialog(fresh);
  }
  const knownSession = fresh.session_id
    ? await lookupKnownSession(pid, fresh.session_id)
    : null;
  const intro = el("div");
  intro.append(
    block(
      "待撤销票据信息",
      renderTicketFacts(
        fresh,
        knownSession?.native_id || "",
        knownSession?.installation_id || "",
      ),
    ),
  );
  let updated = null;
  dialog(
    "撤销运行票据",
    [
      {
        key: "reason",
        label: "撤销理由（必填）",
        multiline: true,
        required: true,
        placeholder: "写明撤销原因，例如：已取消本次启动或窗口未打开",
      },
    ],
    async (data, requestId) => {
      const reason = (data.reason || "").trim();
      if (!reason) throw new Error("请填写撤销理由。");
      const payload = {
        project_id: fresh.project_id || pid,
        kind: fresh.kind,
        ticket_id: fresh.ticket_id,
        expected_revision: Number(fresh.revision),
        reason,
        request_id: requestId,
      };
      if (fresh.session_id) payload.session_id = fresh.session_id;
      updated = await api("session.ticket-cancel", payload);
    },
    {
      intro,
      submit: "确认撤销",
      afterSave: async () => {
        status(`已撤销票据 ${fresh.ticket_id}（状态：${updated?.state || "not_started"}）`);
        if (updated) await openTicketDialog(updated);
      },
    },
  );
}

async function openTicketReconcileDialog(ticketRef) {
  const pid = ticketRef.project_id || state.project;
  const fresh = await api(
    "session.ticket-status",
    ticketStatusParams(ticketRef, pid),
  );
  if (fresh.finished_at) {
    return openTicketDialog(fresh);
  }
  const knownSession = fresh.session_id
    ? await lookupKnownSession(pid, fresh.session_id)
    : null;
  const knownInstallationId =
    fresh.installation_id || knownSession?.installation_id || "";
  const knownNativeId = fresh.native_id || knownSession?.native_id || "";
  const recordedTerminal = fresh.terminal || "";
  const legacyOpened = isLegacyOpenedTicket(fresh);
  const canNeverStarted =
    !legacyOpened && Boolean(fresh.actions?.includes("cancel"));
  const hasMatching = Object.values(fresh.observations || {}).includes("matching");

  const intro = el("div");
  intro.append(
    block(
      "待核对票据信息",
      renderTicketFacts(fresh, knownNativeId, knownInstallationId),
    ),
  );
  if (hasMatching) {
    intro.append(
      el(
        "div",
        "当前观测显示仍有匹配进程或原终端处于活跃状态（matching），请先确认原终端已关闭、worker 已隔离且宿主进程已退出后再提交核对。",
        "callout-warn",
      ),
    );
  }
  if (legacyOpened) {
    intro.append(
      el(
        "div",
        "旧打开票据（kind=open、legacy=true、state=opened）仅允许核实后提交 stopped。请核实上方项目、会话、原票号、当前 revision、精确安装 ID 与原生会话 ID，确认原终端已关闭、原生会话已停止且旧 worker 执行环境已退出或被可靠隔离；仅观察不到窗口时请取消并保留占用。",
        "callout-warn",
      ),
    );
  } else if (fresh.session_id) {
    intro.append(
      el(
        "p",
        `已绑定目标：native_target 必须填写原生会话 ID${knownNativeId ? `（${knownNativeId}）` : ""} 或 session_id（${fresh.session_id}）。`,
        "small",
      ),
    );
  }

  const workerDispOptions = [
    ["exited", "已退出（exited）"],
    ["isolated", "已隔离（isolated）"],
  ];
  if (canNeverStarted) {
    workerDispOptions.push([
      "never_started",
      "已证实未消费（never_started）",
    ]);
  }

  const formSpecs = legacyOpened
    ? [
        {
          key: "disposition",
          label: "核对结论（disposition，旧打开票据仅允许 stopped）",
          options: [["stopped", "已确认停止（stopped）"]],
          value: "stopped",
          required: true,
        },
        {
          key: "installation_id",
          label: "精确安装 ID（installation_id，请核实）",
          value: knownInstallationId,
          required: true,
          placeholder: "对应会话的精确 installation_id",
        },
        {
          key: "native_target",
          label: "精确原生会话 ID（native_target，请核实）",
          value: knownNativeId,
          required: true,
          placeholder: "对应会话的精确原生 ID（native_id）",
        },
        {
          key: "terminal",
          label: recordedTerminal
            ? "原终端标识（terminal，已带入状态查询返回的 TTY）"
            : "原终端标识（terminal，必填）",
          value: recordedTerminal,
          required: true,
          placeholder: "例如：/dev/ttys003 或用户核实的原终端标识",
        },
        {
          key: "terminal_closed",
          type: "checkbox",
          value: "true",
          label:
            "我已明确核实上述原终端已关闭（提交 terminal_closed=true；仅观察不到窗口时请勿勾选并保留占用）",
          required: true,
        },
        {
          key: "worker_verification",
          label: "旧 worker 执行环境核实过程（worker_verification，必填）",
          multiline: true,
          required: true,
          placeholder:
            "描述如何核实旧 worker 的执行环境已退出或被可靠隔离（例如：已核对原托管终端与进程树，确认无残留执行进程）",
        },
        {
          key: "method",
          label: "核实方式（method，须同时核实原生会话已停止）",
          required: true,
          placeholder: "例如：检查原生会话历史与原终端进程，确认原生会话已停止",
        },
        {
          key: "worker_disposition",
          label: "持权 worker 处置（worker_disposition）",
          options: workerDispOptions,
          value: "exited",
          required: true,
        },
        {
          key: "observation",
          label: "已核实宿主结论（observation，须确认原生会话已停止）",
          options: [["stopped", "已核实原生会话停止（stopped）"]],
          value: "stopped",
          required: true,
        },
        {
          key: "reason",
          label: "核对理由（reason，必填）",
          multiline: true,
          required: true,
          placeholder: "说明核实依据与停止结论",
        },
      ]
    : [
        {
          key: "disposition",
          label: "核对结论（disposition）",
          options: [
            ["stopped", "已确认停止（stopped）"],
            ["not_started", "已确认未启动（not_started）"],
          ],
          value: "stopped",
          required: true,
        },
        {
          key: "native_target",
          label: "已核实原生目标（native_target）",
          value: knownNativeId || fresh.session_id || "",
          required: true,
          placeholder: fresh.session_id
            ? "填写原生会话 ID 或 session_id"
            : "例如：核实过的首轮会话记录或宿主目标标识",
        },
        {
          key: "method",
          label: "核实方式（method）",
          required: true,
          placeholder: "例如：检查宿主会话历史 / 检查终端与进程列表",
        },
        {
          key: "worker_disposition",
          label: "持权 worker 处置（worker_disposition）",
          options: workerDispOptions,
          value: "exited",
          required: true,
        },
        {
          key: "observation",
          label: "已核实宿主结论（observation，须与 disposition 一致）",
          options: [
            ["stopped", "已核实停止（stopped）"],
            ["not_started", "已核实未启动（not_started）"],
          ],
          value: "stopped",
          required: true,
        },
        {
          key: "reason",
          label: "核对理由（reason，必填）",
          multiline: true,
          required: true,
          placeholder: "说明核对依据与结论",
        },
      ];

  let updated = null;
  const fields = dialog(
    legacyOpened ? "人工核对旧打开票据" : "人工核对运行票据",
    formSpecs,
    async (data, requestId) => {
      const reason = (data.reason || "").trim();
      const nativeTarget = (data.native_target || "").trim();
      const method = (data.method || "").trim();
      const disposition = legacyOpened ? "stopped" : data.disposition;
      const observation = legacyOpened ? "stopped" : data.observation;
      const workerDisposition = data.worker_disposition;
      if (!reason) throw new Error("请填写核对理由。");
      if (!nativeTarget || !method) {
        throw new Error("请完整填写 native_target 与 method。");
      }
      if (observation !== disposition) {
        throw new Error(
          "observation 必须与 disposition 一致（同为 stopped 或同为 not_started）。",
        );
      }

      let evidence;
      if (legacyOpened) {
        const installationId = (data.installation_id || "").trim();
        const terminal = (data.terminal || "").trim();
        const terminalClosed = data.terminal_closed === "true";
        const workerVerification = (data.worker_verification || "").trim();
        if (!installationId) {
          throw new Error("请核实并填写精确安装 ID（installation_id）。");
        }
        if (knownInstallationId && installationId !== knownInstallationId) {
          throw new Error(
            `installation_id 必须与当前会话的精确安装 ID 一致（${knownInstallationId}）。`,
          );
        }
        if (knownNativeId && nativeTarget !== knownNativeId) {
          throw new Error(
            `旧打开票据的 native_target 必须填写精确原生会话 ID（${knownNativeId}）。`,
          );
        }
        if (!terminal) {
          throw new Error("请填写已核实的原终端标识（terminal）。");
        }
        if (recordedTerminal && terminal !== recordedTerminal) {
          throw new Error(
            `状态查询已记录原终端 TTY（${recordedTerminal}），请核实并使用该终端标识。`,
          );
        }
        if (!terminalClosed) {
          throw new Error(
            "请明确确认原终端已关闭（terminal_closed）；仅观察不到窗口时请保留占用。",
          );
        }
        if (!workerVerification) {
          throw new Error(
            "请填写旧 worker 执行环境核实过程（worker_verification）。",
          );
        }
        evidence = {
          installation_id: installationId,
          native_target: nativeTarget,
          terminal,
          terminal_closed: true,
          worker_verification: workerVerification,
          method,
          worker_disposition: workerDisposition,
          observation: "stopped",
        };
      } else {
        if (
          fresh.session_id &&
          knownNativeId &&
          nativeTarget !== fresh.session_id &&
          nativeTarget !== knownNativeId
        ) {
          throw new Error(
            `已绑定目标的 native_target 必须填写原生 ID（${knownNativeId}）或 session_id（${fresh.session_id}）。`,
          );
        }
        evidence = {
          native_target: nativeTarget,
          method,
          worker_disposition: workerDisposition,
          observation,
        };
      }

      const payload = {
        project_id: fresh.project_id || pid,
        kind: fresh.kind,
        ticket_id: fresh.ticket_id,
        expected_revision: Number(fresh.revision),
        disposition,
        reason,
        evidence,
        request_id: requestId,
      };
      if (fresh.session_id) payload.session_id = fresh.session_id;
      updated = await api("session.ticket-reconcile", payload);
    },
    {
      intro,
      cancel: legacyOpened ? "取消（保留占用）" : undefined,
      submit: legacyOpened ? "核实并提交已停止" : "提交人工核对",
      afterSave: async () => {
        status(`已完成人工核对（状态：${updated?.state || ""}）`);
        if (updated) await openTicketDialog(updated);
      },
    },
  );

  const dispSelect = fields.querySelector("[name=disposition]");
  const obsSelect = fields.querySelector("[name=observation]");
  dispSelect?.addEventListener("change", () => {
    if (obsSelect) obsSelect.value = dispSelect.value;
  });
  if (fresh.session_id) {
    const targetInput = fields.querySelector("[name=native_target]");
    const listId = "crew-ticket-native-targets";
    const datalist = el("datalist");
    datalist.id = listId;
    if (knownNativeId) datalist.append(new Option(knownNativeId));
    if (!legacyOpened) datalist.append(new Option(fresh.session_id));
    targetInput?.setAttribute("list", listId);
    fields.append(datalist);
  }
}

function parseWorkdirIdentity(raw) {
  if (!raw) return null;
  if (typeof raw === "object") return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function formatDirObj(obj) {
  if (!obj || typeof obj !== "object") return null;
  const idText = Array.isArray(obj.id) ? `[${obj.id.join(", ")}]` : obj.id != null ? String(obj.id) : "";
  return [obj.path, idText ? `对象 ID ${idText}` : ""].filter(Boolean).join(" · ");
}

function renderWorkdirIdentity(identity) {
  const parsed = parseWorkdirIdentity(identity);
  if (!parsed) {
    return el("p", "无已冻结目录身份对象（null / legacy）", "muted");
  }
  const wrap = el("div");
  wrap.append(
    facts([
      ["类型（kind）", parsed.kind === "git" ? "Git 仓库（git）" : parsed.kind === "directory" ? "普通目录（directory）" : parsed.kind],
      ["平台（platform）", parsed.platform],
      ["项目根（root）", formatDirObj(parsed.root)],
      ["工作目录（cwd）", formatDirObj(parsed.cwd)],
      ["Git 顶层（toplevel）", formatDirObj(parsed.toplevel)],
      ["Git 目录（git_dir）", formatDirObj(parsed.git_dir)],
      ["Git 公共目录（common_dir）", formatDirObj(parsed.common_dir)],
    ]),
  );
  const rawDetails = el("details");
  rawDetails.append(
    el("summary", "查看身份对象原始 JSON", "small"),
    el("pre", JSON.stringify(parsed, null, 2), "code"),
  );
  wrap.append(rawDetails);
  return wrap;
}

function showRebindResultDialog(result, previousRev) {
  const box = el("div", null, "rebind-grid");
  box.append(
    facts([
      ["会话 ID", result.session_id],
      [
        "身份版本（identity_rev）",
        previousRev != null
          ? `v${previousRev} → v${result.identity_rev}`
          : `v${result.identity_rev}`,
      ],
      ["旧工作目录", result.old_workdir],
      ["新工作目录", result.new_workdir],
    ]),
    block("旧目录身份对象（old_identity）", renderWorkdirIdentity(result.old_identity)),
    block("新目录身份对象（new_identity）", renderWorkdirIdentity(result.new_identity)),
  );
  dialog("已完成工作目录重绑", [], null, { extra: box });
}

async function rebindSessionDialog(sessionRef, projectId = state.project) {
  const pid = projectId || state.project;
  const session =
    (await lookupKnownSession(pid, sessionRef?.session_id)) || sessionRef;
  const oldRev = Number(session.identity_rev ?? 0);
  const rt = state.runtimes.find(
    (r) => r.installation_id === session.installation_id,
  );
  const intro = el("div");
  intro.append(
    block(
      "当前会话与旧目录信息",
      facts([
        ["项目", projectDisplayName(pid)],
        ["会话 ID（session_id）", session.session_id],
        [
          "执行端（installation_id）",
          [rt?.adapter || session.adapter, session.installation_id]
            .filter(Boolean)
            .join(" · "),
        ],
        ["原生会话 ID（native_id）", session.native_id],
        ["当前身份版本（expected_identity_rev）", String(oldRev)],
        ["旧工作目录（workdir）", session.workdir],
      ]),
    ),
    block("旧目录身份对象", renderWorkdirIdentity(session.workdir_identity)),
  );

  let rebindResult = null;
  dialog(
    "重绑会话工作目录",
    [
      {
        key: "workdir",
        label: "新工作目录（workdir）",
        value: session.workdir || "",
        required: true,
        placeholder: "输入新的绝对目录路径",
      },
      {
        key: "reason",
        label: "重绑理由（reason）",
        multiline: true,
        required: true,
        placeholder: "例如：已核实项目目录迁移或重新检出",
      },
    ],
    async (data, requestId) => {
      const workdir = (data.workdir || "").trim();
      const reason = (data.reason || "").trim();
      if (!workdir) throw new Error("请填写新的工作目录。");
      if (!reason) throw new Error("请填写重绑理由。");
      rebindResult = await api("session.rebind", {
        project_id: pid,
        session_id: session.session_id,
        installation_id: session.installation_id,
        native_id: session.native_id,
        workdir,
        expected_identity_rev: oldRev,
        reason,
        request_id: requestId,
      });
    },
    {
      intro,
      submit: "确认重绑",
      afterSave: () => {
        status(`已重绑会话 ${session.session_id}，新身份版本 v${rebindResult.identity_rev}`);
        if (rebindResult) showRebindResultDialog(rebindResult, oldRev);
      },
    },
  );
}

function renderRuleSources(ruleSources) {
  const entries = Object.entries(ruleSources || {});
  if (!entries.length) {
    return el("p", "当前目录及配置路径下未检测到规则文件（AGENTS.md / AGENTS.override.md）。", "muted");
  }
  const list = el("div", null, "rule-sources-list");
  for (const [path, digest] of entries) {
    const row = el("div", null, "rule-source-row");
    row.append(el("div", path, "code"), el("div", `摘要：${digest}`, "small code"));
    list.append(row);
  }
  return list;
}

function acknowledgeRulesDialog(task, recovery) {
  const projectId = task.project_id || state.project;
  const intro = el("div");
  intro.append(
    facts([
      ["任务", `${task.title || task.task_id}（修订号 ${task.revision}）`],
      ["当前授权版本", `v${task.policy_revision}`],
      ["规则摘要（rules_digest）", recovery?.rules_digest || null],
    ]),
    block("当前规则来源（路径 → 摘要）", renderRuleSources(recovery?.rule_sources)),
  );
  dialog(
    "确认规则变动",
    [
      {
        key: "reason",
        label: "确认说明（可选）",
        multiline: true,
        placeholder: "例如：已核对最新 AGENTS.md 规则改动",
      },
    ],
    async (data, requestId) => {
      const payload = {
        project_id: projectId,
        task_id: task.task_id,
        expected_version: task.revision,
        acknowledge_rules: true,
        request_id: requestId,
      };
      if (recovery?.rules_digest) {
        payload.expected_rules_digest = recovery.rules_digest;
      }
      if (data.reason?.trim()) payload.reason = data.reason.trim();
      await api("task.policy", payload);
    },
    {
      intro,
      submit: "确认规则变动",
      afterSave: () => {
        status("已确认规则变动，任务规则基线与授权版本已更新。");
      },
    },
  );
}

function humanOpenReason(result) {
  if (result.action === "focus" && result.executed)
    return "已聚焦到该会话所在的本机终端窗口。";
  if (result.action === "open_requested" || result.state === "open_requested")
    return "已向本机终端发起开窗请求（尚未确认实际进入原生会话）；请通过只读票据状态查询确认进入进度。";
  const raw = result.reason || "";
  if (/Terminal is waiting to enter the session/i.test(raw))
    return "已有终端正在等待进入该会话，请检查既有终端或系统自动化提示；也可在下方查看当前票据并选择撤销或核对。";
  if (/session opening is recorded, but its terminal cannot be verified/i.test(raw))
    return "系统记录该会话已有打开占用，但未能自动核实原终端；仅观察不到窗口时请保留占用，核实后再对下方当前票据处理。";
  if (/attached interactive terminal is required/i.test(raw))
    return "需要附着的交互式终端才能直接进入，请复制下方命令在终端中运行。";
  if (/cached target has no execution receipt/i.test(raw))
    return "请检查既有终端；缓存目标没有执行回执，未自动重新打开。";
  if (/busy|idle state is unconfirmed/i.test(raw))
    return "该会话当前可能仍在运行或尚未确认空闲，为避免并发写入未自动续接；请确认原窗口状态或改用定位信息。";
  if (/no confirmed ID-based resume/i.test(raw))
    return "当前执行端尚未确认按 ID 续接能力，请到「路由与执行端」重新探测，或使用下方会话标识手动进入。";
  if (/could not be focused/i.test(raw))
    return "原终端标签页未能自动聚焦，请切换至对应终端或复制下方命令。";
  if (/No graphical terminal/i.test(raw))
    return "当前环境未检测到可启动的图形终端，请复制下方命令在终端中运行。";
  return raw || (result.executed ? "已打开会话" : "可按会话标识续接");
}

async function openSession(task, role, attempt, session) {
  const args = {
    ...projectParams(),
    task_id: task,
    role_id: role,
    execute: true,
    terminal: "desktop",
    request_id: crypto.randomUUID(),
  };
  if (attempt) args.attempt_id = attempt;
  if (session) args.session_id = session;
  let result;
  try {
    result = await api("session.open", args);
  } catch (error) {
    if (error.code === "WORKDIR_CHANGED") {
      const sessionsRes = await api("session.list", {
        ...projectParams(),
        task_id: task,
        role_id: role,
      }).catch(() => ({ items: [] }));
      const matched =
        sessionsRes.items?.find((s) => !session || s.session_id === session) ||
        sessionsRes.items?.[0] ||
        null;
      const box = el("div");
      box.append(
        el(
          "div",
          "该会话绑定的工作目录或 Git 边界已变更，无法直接打开原生终端。请先核实目录并重绑工作目录。",
          "callout-warn",
        ),
      );
      if (matched) {
        const acts = el("div", null, "actions");
        acts.append(
          button("重绑工作目录", () => rebindSessionDialog(matched), "primary"),
        );
        box.append(acts);
      }
      return dialog("工作目录已变更", [], null, { extra: box });
    }
    if (error.code === "AMBIGUOUS_TARGET") {
      const [sessionsRes, taskObj] = await Promise.all([
        api("session.list", {
          ...projectParams(),
          task_id: task,
          role_id: role,
        }),
        state.taskDetails.has(task)
          ? Promise.resolve(state.taskDetails.get(task))
          : api("task.get", {
              ...projectParams(),
              task_id: task,
              read_only: true,
            }).catch(() => null),
      ]);
      const list = el("div", null, "member-list");
      for (const item of sessionsRes.items) {
        const rt = state.runtimes.find(
          (r) => r.installation_id === item.installation_id,
        );
        const att = (taskObj?.attempts || [])
          .slice()
          .reverse()
          .find(
            (a) => a.session_id === item.session_id && a.role_id === role,
          );
        const choice = button(
          "",
          () => openSession(task, role, att?.attempt_id || null, item.session_id),
          "session-choice",
        );
        choice.append(
          el(
            "strong",
            [
              rt?.adapter || "宿主",
              item.native_id || item.session_id,
            ].join(" · "),
          ),
          el(
            "span",
            [
              att ? stageLabels[att.stage] || att.stage : "已关联此任务",
              sessionStateLabel(item.state),
              timeLabel(item.observed_at),
            ]
              .filter(Boolean)
              .join(" · "),
            "small",
          ),
        );
        list.append(choice);
      }
      return dialog("选择此任务的会话", [], null, { extra: list });
    }
    if (error.code === "NOT_FOUND") {
      const taskObj =
        state.taskDetails.get(task) ||
        (await api("task.get", {
          ...projectParams(),
          task_id: task,
          read_only: true,
        }).catch(() => null));
      const roleObj = roleLookup(role, taskObj);
      const box = el("div");
      const isCoord = roleObj?.group_name === "coordination";
      box.append(
        el(
          "p",
          isCoord
            ? `角色「${roleName(role, taskObj)}」属于协调组，当前未在此任务上绑定执行会话。实际开发或评审会话通常归属于执行组成员。`
            : `角色「${roleName(role, taskObj)}」目前还没有关联到此任务的宿主会话。`,
          "body-copy",
        ),
      );
      const otherAttempts = [];
      const seenSessions = new Set();
      for (const a of [...(taskObj?.attempts || [])].reverse()) {
        const key = `${a.role_id}:${a.session_id}`;
        if (a.role_id !== role && !seenSessions.has(key)) {
          seenSessions.add(key);
          otherAttempts.push(a);
        }
      }
      if (otherAttempts.length) {
        const alt = el("div", null, "actions");
        for (const a of otherAttempts.slice(0, 3)) {
          alt.append(
            button(
              `打开${stageLabels[a.stage] || "执行"}会话（${roleName(a.role_id, taskObj)}）`,
              () => openSession(task, a.role_id, a.attempt_id),
              "primary",
            ),
          );
        }
        box.append(block("此任务已有可执行会话", alt));
      }
      const nextActions = el("div", null, "actions");
      nextActions.append(
        button(
          "为此角色绑定已有会话",
          () => bindSession(task, role),
          otherAttempts.length ? "" : "primary",
        ),
      );
      if (roleObj) {
        nextActions.append(
          button("查看角色设置", () => editRole(roleObj)),
        );
      }
      box.append(block("可行操作", nextActions));
      return dialog("尚无关联会话", [], null, { extra: box });
    }
    throw error;
  }

  const pid = result.project_id || state.project;
  const locateOpeningTicket =
    result.action === "locate" &&
    result.opening_ticket &&
    result.opening_ticket.ticket_id
      ? {
          project_id: result.opening_ticket.project_id || pid,
          session_id: result.opening_ticket.session_id || result.session_id || "",
          kind: result.opening_ticket.kind || "open",
          ticket_id: result.opening_ticket.ticket_id,
        }
      : null;

  const openTicketId = locateOpeningTicket
    ? locateOpeningTicket.ticket_id
    : result.ticket_id || result.open_id || "";
  let currentResult = result;
  let trackedTicket = null;
  let ticketQueryError = null;
  let pollBusy = false;

  if (locateOpeningTicket) {
    try {
      trackedTicket = await api(
        "session.ticket-status",
        ticketStatusParams(locateOpeningTicket, pid),
      );
    } catch (error) {
      ticketQueryError = error;
    }
  } else if (
    openTicketId &&
    !result.finished_at &&
    result.error_code === "RECONCILE_REQUIRED"
  ) {
    try {
      const latest = await api(
        "session.ticket-status",
        ticketStatusParams(
          {
            project_id: pid,
            session_id: result.session_id,
            kind: "open",
            ticket_id: openTicketId,
          },
          pid,
        ),
      );
      currentResult = { ...currentResult, ...latest };
    } catch {
      // Keep the returned open result if immediate status probing fails.
    }
  }

  const box = el("div");
  const infoHost = el("div");
  const actionRow = el("div", null, "actions");
  box.append(infoHost);

  const openTitleFor = (item, ticket = null) => {
    if (locateOpeningTicket) {
      if (ticket?.finished_at) return "原打开票据已结束";
      if (isLegacyOpenedTicket(ticket)) return "已有占用中的旧打开票据";
      return "已有进行中的打开票据";
    }
    if (item.action === "focus" && item.executed) return "已聚焦会话窗口";
    if (item.authorized_at || (item.action === "resume" && item.executed))
      return "已实际进入原生会话";
    if (item.state === "not_started" || item.state === "failed")
      return "开窗未进入会话";
    if (item.state === "unknown") return "开窗状态待核对";
    if (
      item.action === "open_requested" ||
      item.state === "open_requested" ||
      item.state === "reserved" ||
      item.state === "claimed"
    )
      return "已请求开窗（待确认进入）";
    return item.executed ? "已打开会话" : "会话位置";
  };

  const renderOpenBody = () => {
    infoHost.replaceChildren();
    actionRow.replaceChildren();

    if (locateOpeningTicket) {
      if (result.error_code === "RECONCILE_REQUIRED") {
        infoHost.append(
          el(
            "div",
            `RECONCILE_REQUIRED：${result.detail || result.reason || "需核实后继续处理"}`,
            "callout-warn",
          ),
        );
      }
      infoHost.append(
        facts([
          ["角色", roleName(role)],
          ["宿主", [result.adapter, result.profile].filter(Boolean).join(" · ")],
          ["会话标识", result.native_id || result.session_id],
          ["工作目录", result.workdir],
          ["错误码", result.error_code],
          ["定位说明", humanOpenReason(result)],
        ]),
      );
      const locateObs = renderObservations(
        result.observations,
        "本次定位观测（只读）",
        false,
      );
      if (locateObs) infoHost.append(locateObs);
      if (isLegacyOpenedTicket(trackedTicket)) {
        infoHost.append(
          el(
            "div",
            "该会话存在旧打开票据占用（kind=open、legacy=true、state=opened）。仅观察不到窗口时请保留占用；核实原终端已关闭、原生会话已停止且旧 worker 已退出或隔离后，再点击下方「人工核对」提交停止结论。",
            "callout-warn",
          ),
        );
      }
      if (ticketQueryError) {
        if (ticketQueryError.code === "NOT_FOUND" && trackedTicket) {
          infoHost.append(
            el(
              "div",
              "原打开票据已不再处于待处理状态（可能已完成或释放），可关闭弹窗后重新打开会话。",
              "callout-warn",
            ),
          );
        } else {
          infoHost.append(
            el(
              "div",
              ticketQueryError.message || "查询当前打开票据失败。",
              "callout-error",
            ),
          );
          const errNode = buildErrorDetailsNode(ticketQueryError);
          if (errNode) infoHost.append(errNode);
        }
      } else if (trackedTicket) {
        infoHost.append(
          block(
            "当前打开票据（session.ticket-status 只读查询）",
            renderTicketFacts(
              trackedTicket,
              result.native_id || "",
              result.installation_id || "",
            ),
          ),
        );
      } else {
        infoHost.append(
          facts([
            ["当前票据", `${ticketKindLabel(locateOpeningTicket.kind)}（${locateOpeningTicket.kind}） · ${locateOpeningTicket.ticket_id}`],
            ["票据状态", `${ticketStateLabel(result.opening_ticket?.state)}（${result.opening_ticket?.state || "unknown"}）`],
          ]),
        );
      }

      const ticketTarget = trackedTicket || locateOpeningTicket;
      const allowed = trackedTicket?.actions || [];
      actionRow.append(
        button("刷新票据状态（只读）", async () => {
          await refreshOpenTicket();
        }),
      );
      if (allowed.includes("cancel")) {
        actionRow.append(
          button("撤销（cancel）", () => openTicketCancelDialog(ticketTarget)),
        );
      }
      if (allowed.includes("reconcile")) {
        actionRow.append(
          button(
            "人工核对（reconcile）",
            () => openTicketReconcileDialog(ticketTarget),
            "primary",
          ),
        );
      }
      actionRow.append(
        button("查看票据详情", () => openTicketDialog(ticketTarget)),
      );
      if (
        result.ticket_id &&
        !result.finished_at &&
        result.ticket_id !== locateOpeningTicket.ticket_id
      ) {
        actionRow.append(
          button("查看本次聚焦票据", () =>
            openTicketDialog({
              ...result,
              project_id: pid,
              kind: "open",
              ticket_id: result.ticket_id,
            }),
          ),
        );
      }
      if (result.session_id && result.installation_id && result.native_id) {
        actionRow.append(
          button("重绑工作目录", () => rebindSessionDialog(result, pid)),
        );
      }
      if (actionRow.childNodes.length) {
        infoHost.append(actionRow);
      }
      return;
    }

    const entry = describeOpenEntry({ ...currentResult, kind: "open" });
    if (currentResult.error_code === "RECONCILE_REQUIRED") {
      infoHost.append(
        el(
          "div",
          `RECONCILE_REQUIRED：${currentResult.detail || currentResult.reason || "需核实后继续处理"}`,
          "callout-warn",
        ),
      );
    }
    infoHost.append(
      facts([
        ["角色", roleName(role)],
        ["宿主", [currentResult.adapter, currentResult.profile].filter(Boolean).join(" · ")],
        ["会话标识", currentResult.native_id || currentResult.session_id],
        [
          openTicketId ? "票据状态" : "会话状态",
          openTicketId
            ? `${ticketStateLabel(currentResult.state)}（${currentResult.state || "unknown"}）`
            : sessionStateLabel(currentResult.state),
        ],
        ["开窗请求状态", entry.windowStatus],
        ["实际进入状态", entry.enteredStatus],
        ["精确票号", openTicketId || null],
        ["修订号（revision）", currentResult.revision != null ? String(currentResult.revision) : null],
        ["工作目录", currentResult.workdir],
        ["错误码", currentResult.error_code],
        ["定位说明", humanOpenReason(currentResult)],
      ]),
    );
    if (entry.summaryNote) {
      infoHost.append(el("p", entry.summaryNote, "ticket-meta-note"));
    }
    const obsBlock = renderObservations(
      currentResult.observations,
      "进程观测（只读）",
      currentResult.error_code === "RECONCILE_REQUIRED",
    );
    if (obsBlock) infoHost.append(obsBlock);
    if (openTicketId) {
      const ticketTarget = {
        ...currentResult,
        project_id: pid,
        kind: "open",
        ticket_id: openTicketId,
      };
      const allowed = currentResult.actions || [];
      actionRow.append(
        button("刷新票据状态（只读）", async () => {
          await refreshOpenTicket();
        }),
      );
      if (allowed.includes("cancel")) {
        actionRow.append(
          button("撤销（cancel）", () => openTicketCancelDialog(ticketTarget)),
        );
      }
      if (allowed.includes("reconcile")) {
        actionRow.append(
          button(
            "人工核对（reconcile）",
            () => openTicketReconcileDialog(ticketTarget),
            currentResult.state === "unknown" ||
              currentResult.error_code === "RECONCILE_REQUIRED"
              ? "primary"
              : "",
          ),
        );
      }
      actionRow.append(
        button("查看 / 处理此票据", () => openTicketDialog(ticketTarget)),
      );
    }
    if (currentResult.session_id && currentResult.installation_id && currentResult.native_id) {
      actionRow.append(
        button("重绑工作目录", () => rebindSessionDialog(currentResult, pid)),
      );
    }
    if (actionRow.childNodes.length) {
      infoHost.append(actionRow);
    }
  };

  const refreshOpenTicket = async () => {
    if (!openTicketId || pollBusy || !infoHost.isConnected) return;
    pollBusy = true;
    try {
      const queryParams = locateOpeningTicket
        ? ticketStatusParams(locateOpeningTicket, pid)
        : ticketStatusParams(
            {
              project_id: pid,
              session_id: currentResult.session_id,
              kind: "open",
              ticket_id: openTicketId,
            },
            pid,
          );
      const latest = await api("session.ticket-status", queryParams);
      if (!infoHost.isConnected) return;
      if (locateOpeningTicket) {
        trackedTicket = latest;
        ticketQueryError = null;
      } else {
        currentResult = { ...currentResult, ...latest };
      }
      $("dialogTitle").textContent = openTitleFor(currentResult, trackedTicket);
      renderOpenBody();
      if (latest.finished_at) stopDialogPoll();
    } catch (error) {
      if (locateOpeningTicket) {
        ticketQueryError = error;
        if (infoHost.isConnected) renderOpenBody();
      }
      if (error?.code === "NOT_FOUND") stopDialogPoll();
      else if (!locateOpeningTicket) throw error;
    } finally {
      pollBusy = false;
    }
  };

  renderOpenBody();

  if (Array.isArray(result.argv) && result.argv.length) {
    const shell = (s) => "'" + String(s).replaceAll("'", "'\"'\"'") + "'";
    const cmdText = result.argv.map(shell).join(" ");
    const cmdWrap = el("div");
    cmdWrap.append(el("p", cmdText, "code"));
    const copyBtn = button("复制续接命令", async () => {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(cmdText);
        copyBtn.textContent = "已复制";
      } else {
        status("当前浏览器不支持自动复制，请手动选择命令文本。");
      }
    });
    cmdWrap.append(copyBtn);
    box.append(block("续接命令", cmdWrap));
  }
  const titleText = openTitleFor(currentResult, trackedTicket);
  dialog(titleText, [], null, { extra: box });
  const shouldPoll = locateOpeningTicket
    ? !ticketQueryError && !trackedTicket?.finished_at
    : Boolean(openTicketId && !result.finished_at);
  if (shouldPoll) {
    startDialogPoll(refreshOpenTicket, 3000);
  }
}

async function bindSession(task, roleId = "") {
  if (!state.roles.length) {
    const box = el("div");
    box.append(
      el("p", "绑定会话前需要先有项目角色。", "body-copy"),
      button("＋ 新建角色", () => editRole(), "primary"),
    );
    return dialog("先创建项目角色", [], null, { extra: box });
  }
  if (!state.runtimes.length) {
    const box = el("div");
    box.append(
      el(
        "p",
        "尚未发现本机 CLI 执行端。你可以自动探测已安装的 Codex / agy / Claude Code，或手动指定可执行文件。",
        "body-copy",
      ),
    );
    const acts = el("div", null, "actions");
    acts.append(
      button(
        "探测本机 CLI",
        () => probeRuntimesInline(() => bindSession(task, roleId)),
        "primary",
      ),
      button("手动登记执行端", runtimeRegister),
    );
    box.append(acts);
    return dialog("先准备本机执行端", [], null, { extra: box });
  }
  dialog(
    "绑定已有会话",
    [
      {
        key: "role_id",
        label: "项目角色",
        options: state.roles.map((r) => [r.role_id, roleChoiceLabel(r)]),
        value: roleId || undefined,
        required: true,
      },
      {
        key: "installation_id",
        label: "CLI 执行端",
        options: runtimeOptions(),
        required: true,
      },
      {
        key: "native_id",
        label: "宿主会话 ID",
        required: true,
        placeholder: "粘贴宿主提供的精确会话 ID",
      },
      {
        key: "state",
        label: "最近确认的会话状态",
        options: [
          ["idle", "空闲（可复用）"],
          ["stopped", "已停止（可按 ID 续接）"],
          ["unknown", "未知"],
          ["running", "运行中"],
        ],
        value: "idle",
      },
      { key: "workdir", label: "工作目录（可选，默认使用项目目录）" },
    ],
    (data) =>
      api("session.bind", {
        ...projectParams(),
        ...(task ? { task_id: task } : {}),
        ...data,
      }),
    { submit: "绑定会话" },
  );
}

function runtimeOptions() {
  return state.runtimes.map((r) => [
    r.installation_id,
    [r.adapter, r.profile, r.version || r.path].filter(Boolean).join(" · "),
  ]);
}

async function discoverDispatchCandidates(task, route) {
  const isReview = task.phase === "waiting_review";
  const deliveredRoles = new Set();
  const deliveredSessions = new Set();
  if (isReview) {
    for (const a of task.attempts || []) {
      if (a.status === "delivered" || a.stage === "implementation") {
        if (a.status === "delivered") {
          deliveredRoles.add(a.role_id);
          deliveredSessions.add(a.session_id);
        }
      }
    }
  }
  const [projectSessions, linkedSessions] = await Promise.all([
    api("session.list", projectParams()),
    api("session.list", { ...projectParams(), task_id: task.task_id }),
  ]);
  const eligible = [], skipped = [], seen = new Set();
  for (const role of state.roles) {
    const linked = linkedSessions.items.filter((s) => s.role_id === role.role_id);
    const entry = { role, linkedIds: new Set(linked.map((s) => s.session_id)) };
    for (const s of [...linked, ...projectSessions.items.filter((s) => s.role_id === role.role_id)]) {
      const key = `${entry.role.role_id}:${s.session_id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const rt = state.runtimes.find(
        (r) => r.installation_id === s.installation_id,
      );
      const adapter = rt?.adapter || "";
      const linkedToTask = entry.linkedIds.has(s.session_id);
      const candidate = {
        role: entry.role,
        session: s,
        runtime: rt,
        adapter,
        linkedToTask,
      };
      if (!route) continue;
      if (!["idle", "stopped"].includes(s.state)) {
        skipped.push({ ...candidate, reason: "请先核对会话是否空闲" });
        continue;
      }
      if (
        entry.role.runtime_id &&
        entry.role.runtime_id !== s.installation_id
      ) {
        skipped.push({ ...candidate, reason: "与角色默认执行端不一致" });
        continue;
      }
      if (route?.role_type && entry.role.role_type !== route.role_type) {
        skipped.push({
          ...candidate,
          reason: `角色类型为 ${entry.role.role_type}，与当前路由要求（${route.role_type}）不匹配`,
        });
        continue;
      }
      if (route?.adapter && adapter && adapter !== route.adapter) {
        skipped.push({
          ...candidate,
          reason: `宿主为 ${adapter}，与当前路由（${route.adapter}）不匹配`,
        });
        continue;
      }
      if (
        isReview &&
        (deliveredRoles.has(entry.role.role_id) ||
          deliveredSessions.has(s.session_id))
      ) {
        skipped.push({
          ...candidate,
          reason: "独立评审不能复用提交交付的同一角色或会话",
        });
        continue;
      }
      eligible.push(candidate);
    }
  }

  const stateRank = (st) =>
    st === "idle" ? 0 : st === "stopped" ? 1 : st === "unknown" ? 2 : 3;
  const preferredRoleType = route?.preferred_role_type;
  eligible.sort((a, b) => {
    const sDiff = stateRank(a.session.state) - stateRank(b.session.state);
    if (sDiff !== 0) return sDiff;
    const pDiff =
      Number(a.role.role_type !== preferredRoleType) -
      Number(b.role.role_type !== preferredRoleType);
    if (pDiff !== 0) return pDiff;
    return Number(!a.linkedToTask) - Number(!b.linkedToTask);
  });

  return { eligible, skipped };
}

async function dispatch(task) {
  const fullTask =
    state.taskDetails.get(task.task_id) ||
    (await api("task.get", {
      ...projectParams(),
      task_id: task.task_id,
      read_only: true,
    }).catch(() => task));

  if (!state.roles.length) {
    const box = el("div");
    box.append(
      el(
        "p",
        "当前项目还没有可派发的角色。先添加一位执行角色（如实施者或评审者），再将任务交给它。",
        "body-copy",
      ),
    );
    const acts = el("div", null, "actions");
    acts.append(button("＋ 新建角色", () => editRole(), "primary"));
    if (state.projects.length > 1)
      acts.append(button("引入跨项目角色", joinGlobalRoleDialog));
    box.append(acts);
    return dialog("派发前先添加角色", [], null, { extra: box });
  }

  if (!state.runtimes.length) {
    const box = el("div");
    box.append(
      el(
        "p",
        "当前还没有可用的本机 CLI 执行端。先探测已安装的 Codex / agy / Claude Code，或手动登记路径。",
        "body-copy",
      ),
    );
    const acts = el("div", null, "actions");
    acts.append(
      button(
        "探测本机 CLI",
        () => probeRuntimesInline(() => dispatch(fullTask)),
        "primary",
      ),
      button("手动登记执行端", runtimeRegister),
    );
    box.append(acts);
    return dialog("派发前先准备执行端", [], null, { extra: box });
  }

  const routeType =
    fullTask.phase === "waiting_review" ? "review" : fullTask.type;
  let route = null,
    routeError = "";
  try {
    route = await api("route.explain", {
      ...projectParams(),
      type: routeType,
    });
  } catch (err) {
    routeError = err.message;
  }

  const { eligible, skipped } = await discoverDispatchCandidates(
    fullTask,
    route,
  );
  const suggestedRoleId =
    route?.candidates?.[0]?.role_id ||
    state.roles.find((r) => r.group_name === "execution")?.role_id ||
    state.roles[0]?.role_id ||
    "";

  const routeBanner = el("div", null, "route-summary");
  if (route) {
    const stageText =
      fullTask.phase === "waiting_review"
        ? "独立评审"
        : taskTypeLabel(routeType);
    const modelBits = [route.adapter, route.model, route.effort]
      .filter(Boolean)
      .join(" · ");
    routeBanner.textContent = `当前阶段（${stageText}）生效路由：${modelBits}（不会自动切换宿主或模型）`;
  } else {
    routeBanner.textContent = `当前路由未就绪：${routeError || "请先在「路由与执行端」核对规则"}`;
  }

  if (!eligible.length) {
    const box = el("div");
    box.append(routeBanner);
    box.append(
      el(
        "p",
        route
          ? `项目内还没有符合当前路由（${route.adapter}）的可复用会话。你可以绑定工程师已有会话，或明确创建一条新宿主会话。`
          : "请先确认路由配置，再绑定已有会话或新建宿主会话。",
        "body-copy",
      ),
    );
    if (skipped.length) {
      const notes = skipped
        .slice(0, 4)
        .map(
          (item) =>
            `${item.role.display_name}（${item.session.native_id}）：${item.reason}`,
        );
      box.append(block("未自动选用的已有会话", bulletList(notes)));
    }
    const acts = el("div", null, "actions");
    acts.append(
      button(
        "绑定已有会话",
        () => bindSession(fullTask.task_id, suggestedRoleId),
        "primary",
      ),
      button("新建宿主会话", () => startSession(fullTask, suggestedRoleId)),
      button("＋ 新建角色", () => editRole()),
    );
    box.append(block("下一步", acts));
    return dialog("派发任务 · 先选定对话", [], null, { extra: box });
  }

  const targets = eligible.map((c, index) => [
    String(index),
    [
      c.role.display_name,
      c.adapter || "宿主",
      (eligible.filter((item) => item.role.role_id === c.role.role_id).length > 1) ? c.session.native_id : "",
      sessionStateLabel(c.session.state),
      c.linkedToTask ? "本任务已绑定" : "复用项目已有会话",
    ].filter(Boolean).join(" · "),
  ]);

  const extra = el("div");
  extra.append(routeBanner);
  const attribution = el("details", null, "advanced");
  attribution.append(el("summary", "派发来源与说明"));
  const sources = state.bindings.filter((b) =>
    !b.source.startsWith("session:") && roleLookup(b.role_id)?.group_name === "coordination");
  if (sources.length) {
    field(attribution, { key: "binding_id", label: "以谁的身份派发", options: [
      ["", "我本人"], ...sources.map((b) => [b.binding_id, roleName(b.role_id) + " · " + b.source]),
    ] });
  }
  field(attribution, { key: "reason", label: "派发说明（可选）", placeholder: "例如为什么交给这位工程师" });
  extra.append(attribution);
  const preview = el("p", "", "small");
  const secondary = el("div", null, "actions");
  secondary.append(
    button("核对该角色路由", async () => {
      try {
        const select = $("fields").querySelector("[name=target]");
        const target = eligible[Number(select.value)];
        const r = await api("route.explain", {
          ...projectParams(),
          type: routeType,
          role_id: target.role.role_id,
        });
        preview.textContent =
          "命中规则：" +
          [r.adapter, r.model, r.effort, r.source].filter(Boolean).join(" · ");
      } catch (error) {
        preview.textContent = error.message;
      }
    }),
    button("绑定其他已有会话", () =>
      bindSession(fullTask.task_id, suggestedRoleId),
    ),
    button("新建宿主会话", () => startSession(fullTask, suggestedRoleId)),
  );
  extra.append(secondary, preview);
  if (skipped.length) {
    const skippedDetails = el("details", null, "advanced");
    skippedDetails.append(
      el("summary", `已过滤 ${skipped.length} 条不适用会话`),
      bulletList(
        skipped.map(
          (item) =>
            `${item.role.display_name}（${item.session.native_id}）：${item.reason}`,
        ),
      ),
    );
    extra.append(skippedDetails);
  }

  dialog(
    "派发任务",
    [
      {
        key: "target",
        label: "优先复用已有工程师会话",
        options: targets,
      },
      {
        key: "mode",
        label: "派发方式",
        options: [
          ["manual", "仅登记派发（默认安全，不自动启动模型）"],
          ["launch", "派发并立即启动本机宿主运行（将实际调用模型）"],
        ],
        value: "manual",
      },
    ],
    async (data, requestId) => {
      const target = eligible[Number(data.target)];
      if (!target) throw new Error("请选择一个可用的角色与会话。");
      if (!target.linkedToTask) {
        await api("session.bind", {
          ...projectParams(),
          task_id: fullTask.task_id,
          role_id: target.role.role_id,
          installation_id: target.session.installation_id,
          native_id: target.session.native_id,
          workdir: target.session.workdir,
        });
      }
      await api("task.dispatch", {
        ...projectParams(),
        task_id: fullTask.task_id,
        expected_version: fullTask.revision,
        request_id: requestId,
        role_id: target.role.role_id,
        session_id: target.session.session_id,
        ...(data.binding_id ? { binding_id: data.binding_id } : {}),
        ...(data.reason?.trim() ? { reason: data.reason.trim() } : {}),
        launch: data.mode === "launch",
      });
    },
    { extra, submit: "确认派发" },
  );
}

function renderLegacyReconcileSource(source) {
  const src = source || {};
  const legacyPhase = src.legacy_phase
    ? statusLabel(src.legacy_phase) !== src.legacy_phase
      ? `${statusLabel(src.legacy_phase)}（${src.legacy_phase}）`
      : src.legacy_phase
    : "—";
  return facts([
    ["旧宿主（host）", src.host || "—"],
    ["旧任务 ID（legacy_task_id）", src.legacy_task_id || "—"],
    ["迁入前阶段（legacy_phase）", legacyPhase],
    ["来源（source）", src.source || "—"],
  ]);
}

function sessionStateBadge(stateValue) {
  const raw = stateValue || "unknown";
  const node = el("span", `${sessionStateLabel(raw)}（${raw}）`, "badge");
  node.dataset.sessionState = raw;
  if (raw === "idle" || raw === "running") node.classList.add("running");
  else if (raw === "unknown") node.classList.add("waiting");
  return node;
}

function renderTaskSessions(sessions, sessionsError, task) {
  if (sessionsError) {
    const err = el(
      "div",
      "关联会话查询失败：" + (sessionsError?.message || String(sessionsError)),
      "callout-error",
    );
    err.setAttribute("role", "alert");
    return err;
  }
  if (!sessions?.length) {
    return el("p", "当前任务暂无关联会话。", "muted");
  }
  const list = el("div", null, "member-list");
  for (const s of sessions) {
    const rt = state.runtimes.find(
      (r) => r.installation_id === s.installation_id,
    );
    const adapter = s.adapter || rt?.adapter || "—";
    const displayRole = roleName(s.role_id, task);
    const roleText =
      displayRole && displayRole !== s.role_id
        ? `${displayRole}（${s.role_id}）`
        : s.role_id || "—";
    const item = el("div", null, "session-item");
    const head = el("div", null, "session-item-head");
    head.append(
      el("strong", [adapter, displayRole || s.role_id].filter(Boolean).join(" · ")),
      sessionStateBadge(s.state),
    );
    item.append(
      head,
      facts([
        ["session_id", s.session_id || "—"],
        ["role_id", roleText],
        ["adapter", adapter],
        ["state", `${sessionStateLabel(s.state)}（${s.state || "unknown"}）`],
        ["workdir", s.workdir || null],
        ["identity_rev", s.identity_rev != null ? String(s.identity_rev) : null],
      ]),
    );
    if (s.state === "unknown") {
      item.append(
        el(
          "p",
          "此会话状态未知：请先核实该会话，或选择另一条已核实空闲的会话。",
          "session-note",
        ),
      );
    }
    if (s.session_id && s.installation_id && s.native_id) {
      const acts = el("div", null, "actions");
      acts.append(
        button("重绑工作目录", () =>
          rebindSessionDialog(s, task?.project_id || state.project),
        ),
      );
      item.append(acts);
    }
    list.append(item);
  }
  return list;
}

async function reconcileLegacyImport(task) {
  const projectId = task.project_id || state.project;
  let sessions = [];
  let sessionsError = null;
  try {
    const res = await api("session.list", {
      project_id: projectId,
      task_id: task.task_id,
    });
    sessions = res.items || [];
  } catch (error) {
    sessionsError = error;
  }
  if (state.project !== projectId || state.active !== task.task_id) return;

  const intro = el("div");
  intro.append(
    block("迁入来源", renderLegacyReconcileSource(task.reconcile_source)),
    block("关联会话", renderTaskSessions(sessions, sessionsError, task)),
  );

  dialog(
    "核对旧运行",
    [
      {
        key: "disposition",
        type: "checkbox",
        value: "stopped",
        label: "已核实旧宿主停止",
        required: true,
      },
      {
        key: "reason",
        label: "核对理由",
        multiline: true,
        required: true,
        placeholder: "例如：已在旧宿主确认运行结束",
      },
    ],
    async (data, requestId) => {
      if (data.disposition !== "stopped") {
        throw new Error("请先确认「已核实旧宿主停止」。");
      }
      const reason = (data.reason || "").trim();
      if (!reason) {
        throw new Error("请填写核对理由。");
      }
      const decisionKey = JSON.stringify([
        projectId,
        task.task_id,
        task.revision,
        "legacy_import",
        "stopped",
        reason,
      ]);
      const effectiveRequestId =
        pendingReconcileRequests.get(decisionKey) || requestId;
      pendingReconcileRequests.set(decisionKey, effectiveRequestId);
      try {
        await api("task.reconcile", {
          project_id: projectId,
          task_id: task.task_id,
          expected_version: task.revision,
          target: "legacy_import",
          disposition: "stopped",
          reason,
          request_id: effectiveRequestId,
        });
        pendingReconcileRequests.delete(decisionKey);
      } catch (error) {
        if (error.code === "VERSION_CONFLICT") {
          pendingReconcileRequests.delete(decisionKey);
          state.taskDetails.delete(task.task_id);
          $("dialog").close();
          await refresh(true).catch(() => {});
          throw new Error(
            "任务记录已更新（版本冲突），已重新加载最新详情，请核对后再操作。",
          );
        }
        throw error;
      }
    },
    {
      intro,
      submit: "确认旧宿主已停止",
      afterSave: () => {
        status("已核对旧运行，当前阶段：待修订（changes_requested）");
      },
    },
  );
}

function taskAction(task, action, caption, reconcileAttempt = null) {
  const attempt = activeAttempt(task);
  const base = {
    ...projectParams(),
    task_id: task.task_id,
    expected_version: task.revision,
  };
  if (action === "reconcile") {
    const targetAttempt = reconcileAttempt
      ? (task.attempts || []).find((a) => a.attempt_id === reconcileAttempt) ||
        null
      : attempt;
    if (targetAttempt?.launch && !targetAttempt.launch.finished_at) {
      return openTicketReconcileDialog({
        ...targetAttempt.launch,
        project_id: task.project_id || state.project,
        kind: "launch",
        ticket_id: targetAttempt.attempt_id,
      });
    }
    if (targetAttempt) {
      base.attempt_id = targetAttempt.attempt_id;
      if (targetAttempt.session_id) base.session_id = targetAttempt.session_id;
    } else if (reconcileAttempt) {
      base.attempt_id = reconcileAttempt;
    }
  }
  if (["finish", "request-changes"].includes(action)) base.deliverable_id = task.deliverable_id;
  let defs;
  if (["deliver", "review", "progress"].includes(action)) {
    if (!attempt) throw new Error("尚无可关联的派发尝试。");
    Object.assign(base, {
      attempt_id: attempt.attempt_id,
      session_id: attempt.session_id,
      role_id: attempt.role_id,
      policy_revision: task.policy_revision,
    });
    defs = [
      {
        key: "summary",
        label: {
          review: "评审说明",
          deliver: "交付摘要",
          progress: "阶段摘要",
        }[action],
        multiline: true,
        required: true,
      },
    ];
    if (action === "progress") {
      for (const [key, label] of [
        ["next", "下一步"],
        ["blockers", "当前阻塞"],
      ]) {
        const previous = task.context?.[key] || [];
        defs.push({
          key,
          label: label + "（每行一项）",
          value: Array.isArray(previous) ? previous.join("\n") : previous,
          multiline: true,
        });
      }
      defs.push({
        key: "evidence",
        label: "进展证据（每行一项，可选）",
        multiline: true,
      });
    } else if (action === "review") {
      base.deliverable_id = task.latest_delivery?.deliverable_id;
      defs.unshift({
        key: "verdict",
        label: "结论",
        options: [
          ["pass", "通过"],
          ["changes", "退回修改"],
        ],
      });
    } else
      defs.push(
        {
          key: "evidence",
          label: "验证证据（每行一项）",
          multiline: true,
          required: true,
        },
        { key: "files", label: "交付文件（每行一路径）", multiline: true },
      );
  } else {
    defs = [
      action === "finish"
        ? {
            key: "summary",
            label: "签收说明（可选）",
            multiline: true,
            placeholder: "不填将沿用当前摘要",
          }
        : { key: "reason", label: action === "request-changes" ? "请告诉工程师哪里需要修改" : "原因", multiline: true, required: true },
    ];
    if (action === "reconcile")
      defs.unshift({
        key: "disposition",
        label: "宿主核对结果",
        options: [
          ["not_started", "已确认未启动"],
          ["stopped", "已确认停止"],
        ],
      });
  }
  dialog(
    caption,
    defs,
    async (data, requestId) => {
      if ("evidence" in data) data.evidence = lines(data.evidence);
      if ("files" in data) data.files = lines(data.files);
      if (action === "progress") {
        const updates = {};
        for (const key of ["next", "blockers"]) {
          const previous = task.context?.[key] || [];
          const shown = Array.isArray(previous)
            ? previous.join("\n")
            : String(previous);
          if (data[key] !== shown) updates[key] = lines(data[key]);
          delete data[key];
        }
        if (Object.keys(updates).length) data.context = updates;
      }
      try {
        return await api("task." + action, { ...base, ...data, request_id: requestId });
      } catch (error) {
        if (action === "reconcile" && error.code === "VERSION_CONFLICT") {
          state.taskDetails.delete(task.task_id);
          $("dialog").close();
          await refresh(true).catch(() => {});
          throw new Error(
            "任务记录已更新（版本冲突），已重新加载最新详情，请核对后再操作。",
          );
        }
        throw error;
      }
    },
    { submit: caption },
  );
}

const operationLabels = {
  dispatch: "派发",
  progress: "更新进展",
  deliver: "登记交付",
  review: "登记评审",
  finish: "确认签收",
  "request-changes": "退回修改",
  pause: "暂停",
  resume: "继续",
  cancel: "取消任务",
  reconcile: "核对运行",
};

function taskActions(task) {
  if (Array.isArray(task.allowed_actions))
    return task.allowed_actions
      .map((a) => a.replace(/^task\./, ""))
      .filter((a) => a in operationLabels);
  if (["done", "completed", "cancelled"].includes(task.phase)) return [];
  if (["cancelling", "cancel_pending"].includes(task.phase))
    return ["reconcile"];
  if (["needs_reconcile", "dispatch_pending"].includes(task.phase))
    return ["reconcile", "pause", "cancel"];
  if (["paused", "blocked"].includes(task.phase)) return ["resume", "cancel"];
  let step;
  if (activeAttempt(task))
    step = activeAttempt(task).stage === "review" ? "review" : "deliver";
  else if (
    [
      "awaiting_acceptance",
      "ready",
      "ready_to_finish",
      "waiting_acceptance",
    ].includes(task.phase)
  )
    step = "finish";
  else step = "dispatch";
  return [
    step,
    ...(step === "finish" ? ["request-changes"] : []),
    ...(["working", "reviewing"].includes(task.phase) ? ["progress"] : []),
    "pause",
    "cancel",
  ];
}

function formatScope(scope) {
  const knownLabels = {
    allowed_paths: ["允许修改的路径", (v) => (Array.isArray(v) ? v.join("、") : String(v))],
    denied_paths: ["禁止修改的路径", (v) => (Array.isArray(v) ? v.join("、") : String(v))],
    allow_commit: ["允许提交（commit）", (v) => (v ? "允许" : "不允许")],
    allow_push: ["允许推送（push）", (v) => (v ? "允许" : "不允许")],
    allow_deploy: ["允许部署", (v) => (v ? "允许" : "不允许")],
    read_only: ["只读约束", (v) => (v ? "是（仅允许读取）" : "否")],
  };
  const pairs = [];
  for (const [k, v] of Object.entries(scope || {})) {
    if (k in knownLabels) {
      const [label, fmt] = knownLabels[k];
      pairs.push([label, fmt(v)]);
    } else if (Array.isArray(v)) {
      pairs.push([k, v.join("、")]);
    } else if (typeof v === "boolean") {
      pairs.push([k, v ? "是" : "否"]);
    } else if (v && typeof v === "object") {
      pairs.push([k, JSON.stringify(v)]);
    } else if (v != null && v !== "") {
      pairs.push([k, String(v)]);
    }
  }
  const wrap = el("div");
  wrap.append(facts(pairs));
  const raw = el("details");
  raw.append(
    el("summary", "查看原始授权 JSON", "small"),
    el("pre", JSON.stringify(scope, null, 2), "code"),
  );
  wrap.append(raw);
  return wrap;
}

function deliveryFiles(delivery, task) {
  const links = el("div", null, "actions");
  for (const path of Object.keys(delivery.files || {})) {
    links.append(button("查看 " + path, async () => {
      const file = await api("task.preview-file", {
        ...projectParams(), task_id: task.task_id, deliverable_id: delivery.deliverable_id, path,
      });
      const preview = el("div");
      preview.append("content" in file ? el("pre", file.content || "（空文件）", "code") : el("p", file.notice));
      preview.append(el("p", file.path, "small"));
      dialog(file.name, [], null, { extra: preview });
    }));
  }
  return links;
}

function formatDelivery(delivery, task) {
  const wrap = el("div");
  const att = (task.attempts || []).find(
    (a) => a.attempt_id === delivery.attempt_id,
  );
  if (delivery.summary)
    wrap.append(el("p", delivery.summary, "body-copy"));
  wrap.append(
    facts([
      ["交付角色", att ? roleName(att.role_id, task) : null],
      ["交付时间", timeLabel(delivery.created_at)],
      [
        "授权版本",
        delivery.policy_revision != null
          ? "v" + delivery.policy_revision
          : null,
      ],
    ]),
  );
  if (Array.isArray(delivery.evidence) && delivery.evidence.length) {
    wrap.append(block("验证证据", bulletList(delivery.evidence)));
  }
  const raw = el("details");
  raw.append(
    el("summary", "查看文件指纹与原始交付记录", "small"),
    el("pre", JSON.stringify(delivery, null, 2), "code"),
  );
  wrap.append(raw);
  return wrap;
}

function editPolicyDialog(task, params) {
  const scope = task.scope || {};
  const extra = el("div");
  const rawDetails = el("details", null, "advanced");
  rawDetails.append(el("summary", "高级：直接编辑原始授权 JSON（可选）"));
  field(rawDetails, {
    key: "scope_json",
    label: "原始授权 JSON（修改此项将优先采用）",
    value: JSON.stringify(scope, null, 2),
    multiline: true,
  });
  extra.append(rawDetails);
  const originalScopeText = JSON.stringify(scope, null, 2);

  dialog(
    "修改任务约束",
    [
      {
        key: "goal",
        label: "目标",
        value: task.goal,
        multiline: true,
        required: true,
      },
      {
        key: "acceptance",
        label: "验收条件（每行一项）",
        value: (task.acceptance || []).join("\n"),
        multiline: true,
      },
      {
        key: "allowed_paths",
        label: "允许修改的路径（每行一条）",
        value: Array.isArray(scope.allowed_paths)
          ? scope.allowed_paths.join("\n")
          : "",
        multiline: true,
      },
      {
        key: "allow_commit",
        label: "允许提交（commit）",
        options: [
          ["", "不限制 / 保持原样"],
          ["false", "不允许"],
          ["true", "允许"],
        ],
        value:
          typeof scope.allow_commit === "boolean"
            ? String(scope.allow_commit)
            : "",
      },
      { key: "reason", label: "变更原因", required: true },
    ],
    (values, requestId) => {
      let nextScope;
      if (values.scope_json && values.scope_json !== originalScopeText) {
        try {
          nextScope = JSON.parse(values.scope_json);
        } catch {
          throw new Error("原始授权 JSON 格式无效，请检查括号与引号。");
        }
        if (!nextScope || typeof nextScope !== "object" || Array.isArray(nextScope))
          throw new Error("授权 JSON 必须是一个对象（例如 {\"allowed_paths\": [\"crew/\"]}）。");
      } else {
        nextScope = { ...scope };
        const paths = lines(values.allowed_paths);
        if (paths.length) nextScope.allowed_paths = paths;
        else delete nextScope.allowed_paths;
        if (values.allow_commit === "true") nextScope.allow_commit = true;
        else if (values.allow_commit === "false") nextScope.allow_commit = false;
      }
      return api("task.policy", {
        ...params,
        goal: values.goal,
        reason: values.reason,
        scope: nextScope,
        acceptance: lines(values.acceptance),
        expected_version: task.revision,
        request_id: requestId,
      });
    },
    { extra },
  );
}

function renderEventBody(e, task) {
  const payload = e.payload || {};
  const frag = document.createDocumentFragment();
  const type = e.type || e.event_type;

  if (type === "task.reviewed") {
    const verdict =
      payload.verdict === "pass"
        ? "评审通过"
        : payload.verdict === "changes"
          ? "退回修改"
          : payload.verdict || "";
    const text = [verdict, payload.summary].filter(Boolean).join(" · ");
    if (text) frag.append(el("p", text, "body-copy"));
  } else if (type === "attempt.dispatched") {
    const who =
      payload.display_name || roleName(payload.role_id, task) || "执行角色";
    const stage = stageLabels[payload.stage] || payload.stage || "";
    const ver =
      payload.policy_revision != null
        ? ` · 授权版本 v${payload.policy_revision}`
        : "";
    frag.append(
      el("p", `派发给 ${who}${stage ? `（${stage}）` : ""}${ver}`, "body-copy"),
    );
    if (payload.reason) frag.append(el("p", payload.reason, "body-copy"));
  } else if (type === "context.compacted") {
    const trig = triggerLabels[payload.trigger] || payload.trigger || "";
    const count =
      payload.observed_count != null
        ? `累计第 ${payload.observed_count} 次`
        : "";
    frag.append(
      el("p", [trig, count].filter(Boolean).join(" · "), "body-copy"),
    );
  } else if (type === "context.compaction_warning") {
    frag.append(
      el(
        "p",
        `已达到压缩提醒阈值（${payload.observed_count ?? "?"} / ${payload.threshold ?? "?"}），建议核对最新约束。`,
        "body-copy",
      ),
    );
  } else if (type === "policy.updated") {
    const changedKeys = Object.keys(payload.changes || {}).map(
      (k) =>
        ({
          goal: "目标",
          scope_json: "授权范围",
          acceptance_json: "验收条件",
          context_json: "上下文",
        })[k] || k,
    );
    const parts = [
      payload.reason,
      changedKeys.length ? `变更项：${changedKeys.join("、")}` : "",
      payload.policy_revision != null
        ? `授权版本 v${payload.policy_revision}`
        : "",
    ].filter(Boolean);
    if (parts.length) frag.append(el("p", parts.join(" · "), "body-copy"));
  } else if (type === "task.reconcile") {
    const disp =
      payload.target === "legacy_import" && payload.disposition === "stopped"
        ? "已核实旧宿主停止"
        : {
            not_started: "已确认未启动",
            stopped: "已确认停止",
          }[payload.disposition];
    const parts = [disp, payload.reason].filter(Boolean);
    if (parts.length) frag.append(el("p", parts.join(" · "), "body-copy"));
    if (payload.target === "legacy_import") {
      const meta = [
        "迁入旧运行",
        payload.host,
        payload.legacy_task_id,
        payload.phase
          ? `阶段：${statusLabel(payload.phase)}（${payload.phase}）`
          : "",
      ].filter(Boolean);
      if (meta.length) frag.append(el("p", meta.join(" · "), "small"));
    }
  } else {
    const desc = payload.summary || payload.reason || payload.title;
    if (desc) frag.append(el("p", desc, "body-copy"));
  }

  if (Array.isArray(payload.evidence) && payload.evidence.length) {
    frag.append(
      el("p", "证据：" + payload.evidence.join("；"), "small"),
    );
  }
  const files =
    payload.files && typeof payload.files === "object"
      ? Object.keys(payload.files)
      : [];
  if (files.length) {
    frag.append(el("p", "文件：" + files.join("、"), "small"));
  }
  if (payload.context && typeof payload.context === "object") {
    for (const [k, label] of [
      ["next", "下一步"],
      ["blockers", "阻塞"],
      ["decisions", "决定"],
    ]) {
      const vals = payload.context[k];
      if (Array.isArray(vals) && vals.length)
        frag.append(el("p", `${label}：${vals.join("；")}`, "small"));
    }
  }
  return frag;
}

function eventList(task, page, body) {
  const wrap = el("div"),
    list = el("ol", null, "timeline");
  const more = button("加载更多事件", async () => {
    more.disabled = true;
    try {
      append(
        await api("task.events", {
          ...projectParams(),
          task_id: task.task_id,
          after: Number(more.dataset.after),
          limit: 40,
          read_only: true,
        }),
      );
    } finally {
      more.disabled = false;
    }
  });
  function append(result) {
    const rows = result.items || [];
    for (const e of rows) {
      const li = el("li");
      const head = el("div", null, "timeline-head");
      head.append(el("strong", eventLabel(e.type || e.event_type)));
      if (e.seq != null) head.append(el("span", "#" + e.seq, "timeline-seq"));
      const via = e.binding_source || bindingSource(e.binding_id);
      li.append(
        head,
        el(
          "time",
          [
            timeLabel(e.occurred_at || e.recorded_at),
            sourceLabel(e.source),
            e.revision == null ? "" : "任务版本 " + e.revision,
            e.actor_role_id ? roleName(e.actor_role_id, task) : "",
            via ? "接入 " + via : "",
          ]
            .filter(Boolean)
            .join(" · "),
        ),
        renderEventBody(e, task),
      );
      const evidence = el("details"),
        summary = el("summary", "原始事件载荷", "small");
      evidence.append(
        summary,
        el("pre", JSON.stringify(e.payload || {}, null, 2), "code"),
      );
      li.append(evidence);
      list.append(li);
    }
    more.dataset.after = result.next_cursor ?? rows.at(-1)?.seq ?? 0;
    more.hidden = rows.length < 40 || (!result.next_cursor && !rows.length);
  }
  append(page);
  wrap.append(list, more);
  if (!(page.items || []).length) wrap.prepend(el("p", "尚无事件", "muted"));
  body.append(block("时间线", wrap));
}

function buildParticipantsSection(t, taskSessions) {
  const id = t.task_id;
  const sessionMap = new Map((taskSessions || []).map((s) => [s.session_id, s]));
  const roleMap = new Map();

  for (const person of t.participants || []) {
    const role = roleLookup(person.role_id, t) || person;
    roleMap.set(role.role_id, {
      role,
      attempts: [],
      isOwner: role.role_id === t.accountable_role_id,
    });
  }
  for (const a of t.attempts || []) {
    if (!roleMap.has(a.role_id)) {
      roleMap.set(a.role_id, {
        role: roleLookup(a.role_id, t) || {
          role_id: a.role_id,
          display_name: a.role_name || a.role_id,
        },
        attempts: [],
        isOwner: a.role_id === t.accountable_role_id,
      });
    }
    roleMap.get(a.role_id).attempts.push(a);
  }

  const entries = [...roleMap.values()].sort(
    (a, b) => Number(!b.attempts.length) - Number(!a.attempts.length),
  );
  if (!entries.length) return null;

  const list = el("div", null, "member-list");
  for (const entry of entries) {
    const { role, attempts, isOwner } = entry;
    const latest = attempts.at(-1) || null;
    const sess = latest ? sessionMap.get(latest.session_id) : null;
    const rt = sess
      ? state.runtimes.find((r) => r.installation_id === sess.installation_id)
      : null;
    const dutyParts = [];
    if (latest) {
      dutyParts.push(
        `${stageLabels[latest.stage] || latest.stage} · ${attemptStatusLabels[latest.status] || latest.status}`,
      );
    }
    if (isOwner) dutyParts.push("负责人");
    else if (!latest && role.group_name) dutyParts.push(groupName(role.group_name));
    if (sess) {
      dutyParts.push(
        [rt?.adapter, sess.native_id].filter(Boolean).join(" "),
      );
    }

    const row = el("div", null, "member-row");
    const info = el("div", null, "grow");
    info.append(
      el("div", role.display_name || role.role_id, "title"),
      el("div", dutyParts.filter(Boolean).join(" · "), "small"),
    );
    const acts = el("div", null, "actions");
    if (latest) {
      acts.append(
        button("打开会话", () => openSession(id, role.role_id, latest.attempt_id)),
      );
    } else {
      acts.append(button("绑定会话", () => bindSession(id, role.role_id)));
    }
    acts.append(button("设置", () => editRole(role)));
    row.append(
      avatar(
        role,
        () => openSession(id, role.role_id, latest?.attempt_id),
        true,
        { tag: latest ? stageLabels[latest.stage] || "执行" : "角色" },
      ),
      info,
      acts,
    );
    list.append(row);
  }
  return block("参与角色与会话", list);
}

async function loadDetail(panel, id) {
  const version = ++state.detailSerial,
    project = state.project;
  panel.body.replaceChildren(el("p", "正在读取…", "muted"));
  const params = { project_id: project, task_id: id };
  let taskSessions = [];
  let taskStarts = [];
  let taskSessionsError = null;
  const [t, events] = await Promise.all([
    api("task.get", { ...params, read_only: true }),
    api("task.events", { ...params, limit: 40, read_only: true }),
    api("session.list", params).then(
      (res) => {
        taskSessions = res.items || [];
        taskStarts = res.starts || [];
      },
      (err) => {
        taskSessionsError = err;
      },
    ),
  ]);
  if (
    version !== state.detailSerial ||
    state.active !== id ||
    state.project !== project ||
    !panel.node.isConnected
  )
    return;
  state.taskDetails.set(id, t);
  const sessionMap = new Map(taskSessions.map((s) => [s.session_id, s]));
  const isLegacyReconcile = t.reconcile_target === "legacy_import";
  const activeRuleProjection = t.active_attempt_id
    ? (t.compactions || []).find(
        (c) => c.attempt_id && c.attempt_id === t.active_attempt_id,
      ) || null
    : null;
  const hasRuleProjection = Boolean(
    activeRuleProjection &&
      (activeRuleProjection.error_code ||
        "rule_sources" in activeRuleProjection ||
        "rules_digest" in activeRuleProjection ||
        "rule_sources_changed" in activeRuleProjection),
  );

  panel.head.replaceChildren(el("h2", t.title || t.goal), badge(t.phase));
  const body = panel.body;
  body.replaceChildren();

  if (
    activeRuleProjection?.rule_sources_changed === true &&
    !activeRuleProjection.error_code
  ) {
    const ruleBanner = el("div", null, "callout-warn");
    ruleBanner.append(
      el(
        "div",
        "规则文件已变动：请核对下方规则路径与摘要并确认采用新规则，当前执行会话才能继续交付或提交评审。",
      ),
      (() => {
        const acts = el("div", null, "actions");
        acts.append(
          button(
            "确认规则变动",
            () => acknowledgeRulesDialog(t, activeRuleProjection),
            "primary",
          ),
        );
        return acts;
      })(),
    );
    body.append(ruleBanner);
  }
  for (const c of t.compactions || []) {
    if (c.warned) {
      const sess = sessionMap.get(c.session_id);
      const who = sess?.native_id || c.session_id.slice(0, 8);
      body.append(
        el(
          "div",
          `压缩提醒：会话 ${who} 已观测到 ${c.observed_count} 次压缩（阈值 ${c.threshold}），建议核对任务约束或改用新会话。`,
          "callout-warn",
        ),
      );
    }
  }
  const active = activeAttempt(t);
  if (isLegacyReconcile) {
    body.append(
      el(
        "div",
        "迁入旧运行待核对：此任务由旧工作流迁入，请核实旧宿主已停止后再继续或派发新尝试。",
        "callout-warn",
      ),
    );
  } else if (
    t.phase === "needs_reconcile" ||
    active?.launch?.state === "unknown" ||
    active?.launch?.state === "failed"
  ) {
    body.append(
      el(
        "div",
        "运行待核对：" +
          (active?.launch?.detail ||
            "未能确认宿主运行状态，请先核对原会话后再继续或重派。"),
        "callout-warn",
      ),
    );
  }

  const hero = el("div", null, "hero-action");
  hero.append(el("div", nextHeadline(t), "hero-title"));
  const primAttempt = primaryAttempt(t);
  const deciding = t.phase === "waiting_acceptance";
  if (deciding && t.summary) hero.append(el("p", t.summary, "decision-summary"));
  if (deciding && t.latest_delivery) hero.append(deliveryFiles(t.latest_delivery, t));
  const subBits = [
    ...(deciding ? [] : ["待行动：" + nextName(t)]),
    "负责人：" + roleName(t.accountable_role_id, t),
  ];
  if (primAttempt && primAttempt.role_id !== t.accountable_role_id) {
    subBits.push((primAttempt.stage === "review" ? "评审人：" : "执行人：") + roleName(primAttempt.role_id, t));
  }
  if (!deciding && t.updated_at) subBits.push("更新于 " + timeLabel(t.updated_at));
  hero.append(el("div", subBits.join(" · "), "hero-sub"));

  const actionBox = el("div", null, "actions");
  const secondaryBox = el("div", null, "actions");
  const allowed = taskActions(t);
  if (isLegacyReconcile && !allowed.includes("reconcile")) {
    allowed.unshift("reconcile");
  }
  allowed.forEach((a, idx) => {
    const cls =
      idx === 0 && a !== "cancel" && a !== "pause"
        ? "primary"
        : a === "cancel"
          ? "warn"
          : "";
    const label =
      a === "reconcile" && isLegacyReconcile
        ? "核对旧运行"
        : operationLabels[a];
    (["pause", "cancel"].includes(a) ? secondaryBox : actionBox).append(
      button(
        label,
        () =>
          a === "dispatch"
            ? dispatch(t)
            : a === "reconcile" && isLegacyReconcile
              ? reconcileLegacyImport(t)
              : taskAction(t, a, label),
        cls,
      ),
    );
  });
  if (primAttempt) {
    const stageName = stageLabels[primAttempt.stage] || "执行";
    actionBox.append(
      button(
        `打开${stageName}会话（${roleName(primAttempt.role_id, t)}）`,
        () => openSession(id, primAttempt.role_id, primAttempt.attempt_id),
      ),
    );
  }
  hero.append(actionBox);

  for (const attempt of t.attempts || []) {
    if (attempt.attempt_id !== t.active_attempt_id && ["running", "unknown", "cancelling", "dispatch_pending"].includes(attempt.run_state)) {
      secondaryBox.append(button("核对" + roleName(attempt.role_id, t) + "的运行状态",
        () => taskAction(t, "reconcile", "核对运行状态", attempt.attempt_id)));
    }
  }
  secondaryBox.append(
    button("绑定会话", () => bindSession(id)),
    button("新建宿主会话", () => startSession(t)),
  );
  if (
    !CLOSED_PHASES.has(t.phase) &&
    t.phase !== "cancelling" &&
    t.phase !== "cancel_pending"
  ) {
    secondaryBox.append(
      button("修改任务约束", () => editPolicyDialog(t, params)),
    );
  }
  const moreActions = el("details", null, "more-actions");
  moreActions.append(el("summary", "更多操作"), secondaryBox);
  hero.append(moreActions);
  body.append(hero);

  if (isLegacyReconcile) {
    body.append(
      block("核对旧运行 · 迁入来源", renderLegacyReconcileSource(t.reconcile_source)),
      block("关联会话", renderTaskSessions(taskSessions, taskSessionsError, t)),
    );
  }

  if (t.summary && !deciding) {
    const section = block(
      "最近进展",
      typeof t.summary === "string" ? t.summary : JSON.stringify(t.summary),
    );
    if (t.summary_event) {
      section.append(
        el(
          "p",
          [
            "来源：" + sourceLabel(t.summary_event.source),
            eventLabel(t.summary_event.type),
            "事件 #" + t.summary_event.seq,
          ]
            .filter(Boolean)
            .join(" · "),
          "small",
        ),
      );
    }
    body.append(section);
  }

  for (const [key, label] of [
    ["blockers", "当前阻塞"],
    ["next", "下一步"],
    ["progress", "阶段进展"],
    ["decisions", "已定决策"],
  ]) {
    const value = t.context?.[key];
    if (Array.isArray(value) ? value.length : value) {
      const content = Array.isArray(value) ? bulletList(value) : value;
      body.append(block(label, content));
    }
  }

  // Keep evidence near the decision that depends on it.
  if (t.latest_delivery) {
    const evidence = formatDelivery(t.latest_delivery, t);
    if (!deciding) evidence.append(deliveryFiles(t.latest_delivery, t));
    body.append(block("最近交付证据", evidence));
  }

  const membersSection = buildParticipantsSection(t, taskSessions);
  if (membersSection) body.append(membersSection);
  if (!isLegacyReconcile && (taskSessions.length || taskSessionsError)) {
    body.append(
      block("关联会话", renderTaskSessions(taskSessions, taskSessionsError, t)),
    );
  }

  if (t.goal && t.goal !== t.title) body.append(block("目标", t.goal));
  if (t.acceptance?.length) {
    body.append(
      block(
        "验收条件",
        Array.isArray(t.acceptance) ? bulletList(t.acceptance) : t.acceptance,
      ),
    );
  }
  if (t.scope && Object.keys(t.scope).length) {
    const scope = formatScope(t.scope);
    scope.append(el("p", "Crew 会核对登记的交付。宿主中其他工具的读写权限由该宿主管理。", "small"));
    body.append(block("允许范围与授权", scope));
  }

  const attemptIds = new Set((t.attempts || []).map((a) => a.attempt_id));
  const taskStartIds = new Set(taskStarts.map((s) => s.start_id || s.ticket_id));
  const taskTickets = (state.tickets || []).filter(
    (tk) =>
      attemptIds.has(tk.ticket_id) ||
      taskStartIds.has(tk.ticket_id) ||
      (tk.session_id && sessionMap.has(tk.session_id)),
  );
  if (taskTickets.length) {
    const tkList = el("div", null, "ticket-list");
    for (const tk of taskTickets) {
      const card = el("div", null, "ticket-card");
      const head = el("div", null, "ticket-card-head");
      head.append(
        el("strong", `${ticketKindLabel(tk.kind)}（${tk.kind}） · ${tk.ticket_id}`),
        ticketStateBadge(tk.state),
      );
      const pairs = [
        ["项目", projectDisplayName(tk.project_id || project)],
        [tk.legacy ? "原票号" : "精确票号", tk.ticket_id],
        ["已知会话", tk.session_id || "无（尚未绑定会话）"],
        ["revision", String(tk.revision ?? 0)],
      ];
      if (tk.terminal) pairs.push(["已记录终端", tk.terminal]);
      if (tk.kind === "open") {
        const entry = describeOpenEntry(tk);
        pairs.push(["开窗请求", entry.windowStatus], ["实际进入", entry.enteredStatus]);
      }
      if (tk.error_code === "RECONCILE_REQUIRED") {
        pairs.push(["错误码", "RECONCILE_REQUIRED"]);
      }
      const tkReason =
        tk.detail || (tk.reason && tk.reason !== tk.state ? tk.reason : null);
      if (tkReason) pairs.push(["原因 / 说明", tkReason]);
      const obsSummary = formatObservationsSummary(tk.observations);
      if (obsSummary) pairs.push(["当前观测", obsSummary]);
      card.append(head, facts(pairs));
      const acts = el("div", null, "actions");
      acts.append(
        button("查看状态", () =>
          openTicketDialog({ ...tk, project_id: tk.project_id || project }),
        ),
      );
      const tkAllowed = tk.actions || [];
      if (tkAllowed.includes("wake")) {
        acts.append(
          button("唤醒", () =>
            openTicketWakeDialog({ ...tk, project_id: tk.project_id || project }),
          ),
        );
      }
      if (tkAllowed.includes("cancel")) {
        acts.append(
          button("撤销", () =>
            openTicketCancelDialog({ ...tk, project_id: tk.project_id || project }),
          ),
        );
      }
      if (tkAllowed.includes("reconcile")) {
        acts.append(
          button(
            "人工核对",
            () =>
              openTicketReconcileDialog({
                ...tk,
                project_id: tk.project_id || project,
              }),
            "primary",
          ),
        );
      }
      card.append(acts);
      tkList.append(card);
    }
    body.append(block("待处理运行票据", tkList));
  }

  if (hasRuleProjection) {
    const ruleWrap = el("div");
    if (activeRuleProjection.error_code) {
      const diagText = activeRuleProjection.reason
        ? `规则来源诊断（${activeRuleProjection.error_code}）：${activeRuleProjection.reason}`
        : `规则来源诊断：${activeRuleProjection.error_code}`;
      const errBox = el("div", diagText, "callout-error");
      errBox.setAttribute("role", "alert");
      ruleWrap.append(errBox);
      const activeSess = active ? sessionMap.get(active.session_id) : null;
      if (activeRuleProjection.error_code === "WORKDIR_CHANGED" && activeSess) {
        const acts = el("div", null, "actions");
        acts.append(
          button(
            "重绑工作目录",
            () => rebindSessionDialog(activeSess, project),
            "primary",
          ),
        );
        ruleWrap.append(acts);
      }
    } else {
      const head = el("div", null, "ticket-card-head");
      const changed = activeRuleProjection.rule_sources_changed === true;
      const statusBadge = el(
        "span",
        changed ? "规则已变动 · 待确认" : "规则未变动",
        "badge " + (changed ? "danger" : "running"),
      );
      head.append(
        el("span", "当前规则来源（路径 → 摘要）", "small"),
        statusBadge,
      );
      ruleWrap.append(head);
      if (activeRuleProjection.rules_digest) {
        ruleWrap.append(
          facts([["规则总摘要（rules_digest）", activeRuleProjection.rules_digest]]),
        );
      }
      ruleWrap.append(renderRuleSources(activeRuleProjection.rule_sources));
      if (changed) {
        const acts = el("div", null, "actions");
        acts.append(
          button(
            "确认规则变动",
            () => acknowledgeRulesDialog(t, activeRuleProjection),
            "primary",
          ),
        );
        ruleWrap.append(acts);
      }
    }
    body.append(block("规则来源与变动确认", ruleWrap));
  }

  if (t.compactions?.length) {
    const group = el("div");
    for (const c of t.compactions) {
      const sess = sessionMap.get(c.session_id);
      const att = (t.attempts || []).find((a) => a.session_id === c.session_id);
      const sessionTitle = [
        att ? roleName(att.role_id, t) : "",
        sess?.native_id || c.session_id,
      ]
        .filter(Boolean)
        .join(" · ");
      const thresholdText =
        c.threshold === 0 ? "已关闭（0）" : `每会话 ${c.threshold} 次`;
      const obsText = {
        partial: `部分回调缺少唯一键（${c.unkeyed_callbacks || 0} 次待核对）`,
        observed: "已完整观测",
        unknown: "不可观测（宿主未上报压缩信号）",
      }[c.observation];
      const legacyText =
        c.legacy_aggregate == null
          ? null
          : typeof c.legacy_aggregate === "object"
            ? Object.entries(c.legacy_aggregate)
                .map(([k, v]) => `${k}: ${v}`)
                .join(" · ")
            : String(c.legacy_aggregate);
      group.append(
        facts([
          ["会话", sessionTitle],
          [
            "压缩次数",
            c.observed_count == null
              ? "不可观测"
              : `${c.observed_count} 次` + (c.task_count == null ? "" : `（当前尝试 ${c.task_count} 次）`),
          ],
          ["提醒阈值", thresholdText],
          [
            "提醒状态",
            c.warned
              ? "已达到提醒阈值，建议核对约束或开启新会话"
              : c.threshold === 0
                ? "已关闭"
                : c.observed_count == null ? "尚无可确认的计数" : "未达到阈值",
          ],
          ["观测范围", obsText],
          ["最近压缩", c.at ? [triggerLabels[c.trigger] || "", timeLabel(c.at)].filter(Boolean).join(" · ") : null],
          ["任务约束", c.needs_recovery === true ? "等待当前工程师恢复最新约束" : null],
          ["已送达宿主", c.offered_revision ? "v" + c.offered_revision : null],
          ["工程师已取回", c.fetched_revision ? "v" + c.fetched_revision : null],
          ["已确认版本", c.confirmed_policy_revision ? "v" + c.confirmed_policy_revision : null],
          ["规则诊断", c.error_code ? `${c.error_code}${c.reason ? `：${c.reason}` : ""}` : null],
          ["观测开始", timeLabel(c.started_at)],
          ["旧版汇总", legacyText],
        ]),
      );
    }
    const details = el("details", null, "advanced");
    details.open = t.compactions.some((c) => c.warned || c.needs_recovery === true);
    details.append(el("summary", "上下文压缩与恢复"), group);
    body.append(details);
  }

  eventList(t, events, body);

  const tech = el("details", null, "tech-meta");
  tech.append(el("summary", "任务标识与技术信息"));
  tech.append(
    facts([
      ["任务 ID", t.task_id],
      ["当前阶段", `${statusLabel(t.phase)}（${t.phase}）`],
      ["修订号", t.revision],
      ["授权版本", t.policy_revision],
      ["工作类型", `${taskTypeLabel(t.type)}（${t.type}）`],
      ["工作流", workflowLabels[t.workflow] || t.workflow],
      ["完成方式", acceptanceModeLabels[t.acceptance_mode] || t.acceptance_mode],
      ["创建时间", timeLabel(t.created_at)],
      ["最近活动", timeLabel(t.updated_at)],
    ]),
  );
  if (t.attempts?.length) {
    const items = t.attempts.map((a, i) => {
      const routeInfo = [a.route?.adapter, a.route?.model, a.route?.effort]
        .filter(Boolean)
        .join("/");
      const launchInfo = a.launch?.state
        ? `启动:${a.launch.state}${a.launch.detail ? `(${a.launch.detail})` : ""}`
        : "";
      return [
        `#${i + 1}`,
        roleName(a.role_id, t),
        stageLabels[a.stage] || a.stage,
        attemptStatusLabels[a.status] || a.status,
        routeInfo,
        launchInfo,
      ]
        .filter(Boolean)
        .join(" · ");
    });
    tech.append(block("派发尝试记录", bulletList(items)));
  }
  body.append(tech);
}

function startSession(task, defaultRoleId = "") {
  if (!state.runtimes.length || !state.roles.length) {
    const box = el("div");
    box.append(
      el("p", "新建宿主会话前需要先登记本机 CLI 并创建项目角色。", "body-copy"),
    );
    const acts = el("div", null, "actions");
    if (!state.runtimes.length)
      acts.append(
        button(
          "探测本机 CLI",
          () => probeRuntimesInline(() => startSession(task, defaultRoleId)),
          "primary",
        ),
      );
    if (!state.roles.length)
      acts.append(button("＋ 新建角色", () => editRole()));
    box.append(acts);
    return dialog("先准备角色与执行端", [], null, { extra: box });
  }
  const initialRole =
    state.roles.find((r) => r.role_id === defaultRoleId) || state.roles[0];
  const initialInstallId =
    initialRole?.runtime_id &&
    state.runtimes.some((r) => r.installation_id === initialRole.runtime_id)
      ? initialRole.runtime_id
      : state.runtimes[0]?.installation_id;

  const extra = el("div");
  const previewBox = el("div", "正在预览新会话条件…", "route-summary");
  previewBox.setAttribute("role", "status");
  previewBox.setAttribute("aria-live", "polite");
  extra.append(
    previewBox,
    el(
      "p",
      "此操作会直接调用所选本机 CLI 创建新会话并发送首条消息，仅在最新预览通过（can_execute=true）时允许启动。",
      "small",
    ),
  );

  let previewSeq = 0;
  let previewPending = true;
  let latestCanExecute = false;
  let createdTicket = null;
  const dlg = $("dialog");

  const fields = dialog(
    "新建宿主会话",
    [
      {
        key: "role_id",
        label: "角色",
        options: state.roles.map((r) => [r.role_id, roleChoiceLabel(r)]),
        value: initialRole?.role_id || undefined,
      },
      {
        key: "installation_id",
        label: "执行端",
        options: runtimeOptions(),
        value: initialInstallId || undefined,
      },
      {
        key: "prompt",
        label: "首条消息",
        multiline: true,
        required: true,
        value: task?.goal || task?.title || "",
      },
    ],
    async (data, requestId) => {
      if (previewPending || !latestCanExecute) {
        throw new Error("请等待最新预览完成且允许启动后再提交。");
      }
      createdTicket = await api("session.start", {
        ...projectParams(),
        ...data,
        task_id: task.task_id,
        execute: true,
        request_id: requestId,
      });
    },
    {
      extra,
      submit: "创建并启动会话",
      submitClass: "submit-blocked",
      canSubmit: () => !previewPending && latestCanExecute,
      onError: (error) => {
        if (error?.code === "HOST_DISABLED") {
          latestCanExecute = false;
          previewBox.className = "callout-error";
          previewBox.textContent = "此项目已禁用所选宿主";
          error.message = "此项目已禁用所选宿主";
        }
      },
      afterSave: async () => {
        status("已提交新建宿主会话请求");
        if (createdTicket?.start_id || createdTicket?.ticket_id) {
          await openTicketDialog({
            ...createdTicket,
            project_id: createdTicket.project_id || state.project,
            kind: "start",
            ticket_id: createdTicket.ticket_id || createdTicket.start_id,
          });
        }
      },
    },
  );

  const roleSelect = fields.querySelector("[name=role_id]");
  const installSelect = fields.querySelector("[name=installation_id]");

  const runPreview = async () => {
    const seq = ++previewSeq;
    previewPending = true;
    latestCanExecute = false;
    fields._syncSubmit?.();
    setDialogError("");
    previewBox.className = "route-summary";
    previewBox.textContent = "正在预览新会话条件…";
    const roleId = roleSelect.value;
    const installationId = installSelect.value;
    try {
      const preview = await api("session.start", {
        ...projectParams(),
        task_id: task.task_id,
        role_id: roleId,
        installation_id: installationId,
      });
      if (seq !== previewSeq || !dlg.open || !fields.isConnected) return;
      previewPending = false;
      latestCanExecute = preview?.can_execute === true;
      if (latestCanExecute) {
        previewBox.className = "route-summary";
        const bits = [
          preview.adapter,
          preview.model || "默认模型",
          preview.effort,
          preview.workdir,
        ].filter(Boolean);
        previewBox.textContent = "预览通过：" + bits.join(" · ");
      } else {
        previewBox.className = "callout-error";
        previewBox.textContent =
          preview?.error_code === "HOST_DISABLED"
            ? "此项目已禁用所选宿主"
            : preview?.reason || preview?.error_code || "当前所选组合不可启动新会话";
      }
      fields._syncSubmit?.();
    } catch (error) {
      if (seq !== previewSeq || !dlg.open || !fields.isConnected) return;
      previewPending = false;
      latestCanExecute = false;
      previewBox.className = "callout-error";
      previewBox.textContent =
        error?.code === "HOST_DISABLED"
          ? "此项目已禁用所选宿主"
          : error?.message || "新会话预览失败";
      fields._syncSubmit?.();
    }
  };

  roleSelect.addEventListener("change", () => {
    runPreview();
  });
  installSelect.addEventListener("change", () => {
    runPreview();
  });
  runPreview();
}

async function prepareAvatar(file) {
  if (
    !["image/jpeg", "image/png"].includes(file.type) ||
    file.size > 2 * 1024 * 1024
  )
    throw new Error("请选择 2 MiB 以内的 PNG 或 JPEG。");
  const image = await createImageBitmap(file);
  try {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 192;
    const size = Math.min(image.width, image.height);
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, 192, 192);
    ctx.drawImage(
      image,
      (image.width - size) / 2,
      (image.height - size) / 2,
      size,
      size,
      0,
      0,
      192,
      192,
    );
    return canvas.toDataURL("image/jpeg", 0.84);
  } finally {
    image.close();
  }
}

function roleOptions(group) {
  return state.roles.filter((r) => !group || r.group_name === group);
}

async function editRole(roleRef = null) {
  const p = projectParams();
  let role = roleRef;
  if (roleRef?.role_id) {
    role = await api("role.get", { ...p, role_id: roleRef.role_id }).catch(
      () => roleRef,
    );
  }
  const [names, avatars, prompt, sessions] = await Promise.all([
    api("role.names", { ...p, group: role?.group_name || "execution" }),
    api("role.avatars", p),
    role
      ? api("role.prompt", { ...p, role_id: role.role_id })
      : Promise.resolve({}),
    role
      ? api("session.list", { ...p, role_id: role.role_id })
      : Promise.resolve({ items: [] }),
  ]);
  const defs = [
    {
      key: "display_name",
      label: "显示名",
      value: role?.display_name || names.items?.[0] || "",
      required: true,
    },
    {
      key: "group",
      label: "职责组",
      options: [
        ["coordination", "协调组"],
        ["execution", "执行组"],
      ],
      value: role?.group_name || "execution",
    },
    {
      key: "role_type",
      label: "角色类型",
      value: role?.role_type || "implementer",
      required: true,
    },
    {
      key: "avatar_id",
      label: "头像",
      options: [
        ...(role?.avatar_url ? [[role.avatar_id, "当前自定义头像"]] : []),
        ...avatars.items.map((a) => [a, (avatarGlyphs[a] || "●") + " · " + a]),
      ],
      value: role?.avatar_id || avatars.items[0],
    },
    { key: "image", label: "使用本地头像（可选）", type: "file" },
    {
      key: "runtime_id",
      label: "默认执行端",
      options: [["", "暂未绑定"], ...runtimeOptions()],
      value: role?.runtime_id || "",
    },
    {
      key: "overlay",
      label: "用户增量提示词",
      multiline: true,
      value: prompt.overlay || "",
    },
  ];
  if (!role)
    defs.splice(3, 0, {
      key: "scope",
      label: "角色适用范围",
      options: [
        ["project", "仅此项目"],
        ["global", "可加入多个项目"],
      ],
    });
  const extra = el("div");
  if (!state.runtimes.length) {
    const rtHint = el("div", null, "inline-hint");
    rtHint.append(
      el("span", "尚未探测本机 CLI，可先保存角色，或立即探测执行端。"),
      button("探测本机 CLI", () =>
        probeRuntimesInline(() => editRole(role)),
      ),
    );
    extra.append(rtHint);
  }
  const fields = dialog(
    role ? "角色设置" : "新建角色",
    defs,
    async (data, requestId) => {
      if (!data.runtime_id) data.runtime_id = null;
      const file = data.image;
      delete data.image;
      if (file?.size) {
        data.avatar_data = await prepareAvatar(file);
        delete data.avatar_id;
      }
      await api(role ? "role.update" : "role.create", {
        ...p,
        ...data,
        ...(role
          ? { role_id: role.role_id, expected_version: role.revision }
          : {}),
        request_id: requestId,
      });
    },
    { extra },
  );
  fields.querySelector("[name=image]").accept = "image/jpeg,image/png";
  if (!role) {
    const typeInput = fields.querySelector("[name=role_type]");
    let customType = false;
    typeInput.addEventListener("input", () => {
      customType = Boolean(typeInput.value);
    });
    fields.querySelector("[name=group]").addEventListener("change", (e) => {
      if (!customType)
        typeInput.value =
          e.target.value === "coordination" ? "coordinator" : "implementer";
    });
  }
  const input = fields.querySelector("[name=display_name]");
  const options = el("datalist");
  options.id = "crew-role-names";
  for (const name of names.items || []) options.append(new Option(name));
  input.setAttribute("list", options.id);
  extra.append(options);
  let index = 0;
  const swapName = button("从命名库换一个", () => {
    if (names.items?.length)
      input.value = names.items[(index = (index + 1) % names.items.length)];
  });
  swapName.hidden = !(names.items?.length);
  extra.append(swapName);
  fields
    .querySelector("[name=group]")
    .addEventListener("change", async (e) => {
      const group = e.target.value;
      try {
        const updated = await api("role.names", { ...p, group });
        if (fields.querySelector("[name=group]")?.value !== group) return;
        const wasSuggested = (names.items || []).includes(input.value);
        names.items = updated.items || [];
        index = 0;
        options.replaceChildren(...names.items.map((v) => new Option(v)));
        swapName.hidden = !names.items.length;
        if (!role && wasSuggested && names.items.length)
          input.value = names.items[0];
      } catch (error) {
        $("dialogError").textContent = error.message;
      }
    });
  if (role) {
    extra.append(
      facts([
        ["角色 ID", role.role_id],
        ["适用范围", role.scope === "global" ? "可跨项目" : "仅本项目"],
      ]),
    );
    const promptView = el("details", null, "advanced"),
      result = el("pre", prompt.effective || "", "code");
    const defaultText = prompt.default_prompt || "";
    promptView.append(
      el("summary", "预览提示词"),
      block("默认模板", defaultText || "空模板"),
      block("生效文本", result),
    );
    fields.querySelector("[name=overlay]").addEventListener("input", (e) => {
      result.textContent = [defaultText, e.target.value]
        .filter(Boolean)
        .join("\n\n");
    });
    extra.append(promptView);
    const box = el("div", null, "member-list");
    for (const s of sessions.items) {
      const rt = state.runtimes.find(
        (r) => r.installation_id === s.installation_id,
      );
      const row = el("div", null, "member-row");
      const info = el("div", null, "grow");
      info.append(
        el(
          "div",
          [
            rt?.adapter || s.adapter,
            s.native_id,
            sessionStateLabel(s.state),
            timeLabel(s.observed_at),
          ]
            .filter(Boolean)
            .join(" · "),
          "code",
        ),
        el(
          "div",
          [s.workdir, s.identity_rev != null ? `rev ${s.identity_rev}` : ""]
            .filter(Boolean)
            .join(" · "),
          "small",
        ),
      );
      const acts = el("div", null, "actions");
      if (s.session_id && s.installation_id && s.native_id) {
        acts.append(
          button("重绑目录", () => rebindSessionDialog(s, p.project_id)),
        );
      }
      row.append(info, acts);
      box.append(row);
    }
    if (!sessions.items.length) box.append(el("p", "尚未绑定会话", "muted"));
    extra.append(block("项目内会话", box));
    const roleActions = el("div", null, "actions");
    roleActions.append(
      button("绑定接入来源", () =>
        dialog(
          "绑定角色接入来源",
          [
            {
              key: "source",
              label: "Bot、应用或 CLI 的接入标识",
              required: true,
              placeholder: "例如：app:desk",
            },
          ],
          (data) =>
            api("binding.bind", { ...p, ...data, role_id: role.role_id }),
        ),
      ),
    );
    if (role.scope === "global") {
      const others = state.projects.filter(
        (proj) => proj.project_id !== p.project_id,
      );
      if (others.length)
        roleActions.append(
          button("加入其他项目", () =>
            dialog(
              "加入其他项目",
              [
                {
                  key: "project_id",
                  label: "项目",
                  options: choices(others, "project_id", "name"),
                },
              ],
              (data) => api("role.join", { ...data, role_id: role.role_id }),
            ),
          ),
        );
    }
    extra.append(roleActions);
  }
}

function renderRoles() {
  const top = [button("＋ 新建角色", () => editRole(), "primary")];
  if (state.projects.length > 1)
    top.unshift(button("引入跨项目角色", joinGlobalRoleDialog));
  heading("角色", "项目角色", state.roles.length + " 位项目成员", top);
  const content = $("content");
  content.replaceChildren();
  for (const key of ["coordination", "execution"]) {
    const list = roleOptions(key),
      section = panel(groupName(key));
    section.head.append(el("span", list.length + " 位", "small"));
    if (!list.length) section.body.append(el("p", "此组暂无角色", "muted"));
    else {
      const grid = el("div", null, "role-grid");
      for (const role of list) {
        const card = el("div", null, "role-card"),
          info = el("div", null, "grow");
        const runtime = state.runtimes.find(
          (r) => r.installation_id === role.runtime_id,
        );
        info.append(
          el("div", role.display_name, "title"),
          el(
            "div",
            [
              role.role_type,
              runtime?.adapter,
              role.scope === "global" ? "跨项目" : "",
              role.role_id?.slice(0, 7),
            ]
              .filter(Boolean)
              .join(" · "),
            "small",
          ),
        );
        card.append(
          avatar(role, () => editRole(role), false),
          info,
          button("设置", () => editRole(role)),
        );
        grid.append(card);
      }
      section.body.append(grid);
    }
    content.append(section.node);
  }
}

function runtimeRegister() {
  dialog(
    "登记本机执行端",
    [
      {
        key: "adapter",
        label: "适配器",
        options: [
          ["codex", "Codex"],
          ["agy", "agy"],
          ["claude", "Claude Code"],
          ["custom", "自定义"],
        ],
      },
      { key: "path", label: "可执行文件的绝对路径", required: true },
      { key: "profile", label: "配置档", value: "default" },
    ],
    (data) => api("runtime.register", data),
  );
}

function routeBind() {
  dialog(
    "选择项目路由表",
    [{ key: "path", label: "Markdown 路由表路径", required: true }],
    (data) => api("route.bind", { ...projectParams(), ...data }),
  );
}

function renderRoutes(result) {
  heading(
    "路由与执行端",
    "路由与执行端",
    "按任务类型查看本项目采用的模型与宿主。",
    [button("选择路由表", routeBind)],
  );
  const container = $("content");
  container.replaceChildren();
  const routes = panel("生效路由");
  routes.body.append(el("p", result.source || "尚无路由来源", "code"));
  for (const problem of result.problems || []) {
    routes.body.append(el("p", `第 ${problem.line} 行 · ${problem.type || "路由"}：${problem.reason}`, "callout-warn"));
  }
  if (!result.items?.length) {
    routes.body.append(
      el("p", "此来源暂无可用路由", "empty"),
      button("初始化项目路由", () =>
        dialog("初始化项目路由", [], () => api("route.init", projectParams()), {
          submit: "初始化",
        }),
      ),
    );
  } else {
    const scroller = el("div", null, "table-scroll"),
      table = el("table", null, "route-table"),
      head = el("tr");
    for (const label of ["任务类型", "执行端", "模型与强度", "操作"])
      head.append(el("th", label));
    table.append(head);
    for (const route of result.items) {
      const row = el("tr"),
        action = el("td");
      action.append(
        button("预览", async () => {
          const detail = await api("route.explain", {
            ...projectParams(),
            type: route.type,
          });
          dialog("路由预览", [], null, {
            extra: facts([
              ["类型", `${taskTypeLabel(detail.type)}（${detail.type}）`],
              [
                "候选角色",
                detail.candidates?.length
                  ? detail.candidates.map((c) => c.display_name).join("、")
                  : "暂无匹配角色",
              ],
              ["执行端", detail.adapter],
              ["模型", detail.model],
              ["强度", detail.effort],
              ["来源", detail.source],
              ["版本", detail.digest],
            ]),
          });
        }),
      );
      const editable = route.editable_fields || ["adapter", "model", "effort"];
      if (result.writable)
        action.append(
          button("编辑", () =>
            dialog(
              "修改路由",
              [
                {
                  key: "adapter",
                  label: "执行端",
                  value: route.adapter,
                  required: true,
                },
                { key: "model", label: "模型", value: route.model },
                { key: "effort", label: "强度", value: route.effort },
              ].filter((spec) => editable.includes(spec.key)),
              (values) =>
                api("route.update", {
                  ...projectParams(),
                  type: route.type,
                  expected_digest: result.digest,
                  ...values,
                }),
            ),
          ),
        );
      row.append(
        el("td", route.label || taskTypeLabel(route.type)),
        el("td", route.adapter),
        el("td", [route.model, route.effort].filter(Boolean).join(" · ")),
        action,
      );
      table.append(row);
    }
    scroller.append(table);
    routes.body.append(scroller);
  }
  const rt = panel("本机执行端"),
    controls = el("div", null, "actions");
  controls.append(
    button("探测已安装的 CLI", () => probeRuntimesInline()),
    button("手动登记", runtimeRegister),
  );
  rt.head.append(controls);
  for (const installation of state.runtimes) {
    const row = el("div", null, "item"),
      col = el("div");
    col.append(
      el(
        "strong",
        [installation.adapter, installation.version]
          .filter(Boolean)
          .join(" · "),
      ),
      el("p", installation.path, "code"),
      el(
        "p",
        [
          installation.profile,
          ...Object.entries(installation.capabilities || {}).map(
            ([name, cap]) => name + " " + cap,
          ),
        ]
          .filter(Boolean)
          .join(" · "),
        "meta",
      ),
    );
    row.append(col);
    rt.body.append(row);
  }
  if (!state.runtimes.length)
    rt.body.append(
      el("p", "尚未登记执行端，可探测本机或手动指定路径。", "muted"),
    );
  container.append(routes.node, rt.node);
}

$("closeDialog").onclick = () => $("dialog").close();
$("dialog").addEventListener("close", stopDialogPoll);
$("addProject").onclick = register;
$("projectSettings").onclick = () => projectSettings().catch(showError);
$("projects").onchange = async (event) => {
  resetProjectState(event.target.value);
  if (state.view === "overview") state.view = "tasks";
  $("content").replaceChildren();
  try {
    await refresh();
  } catch (e) {
    showError(e);
  }
};
for (const nav of document.querySelectorAll("[data-view]"))
  nav.onclick = async () => {
    state.view = nav.dataset.view;
    $("content").replaceChildren();
    try {
      await refresh();
    } catch (e) {
      showError(e);
    }
  };
async function boot() {
  if (!token) throw new Error("请使用启动 Crew 时终端显示的本机入口打开管台。");
  await loadProjects();
  await refresh();
}
boot().catch(showError);

let polling = false;
setInterval(async () => {
  if (
    polling ||
    !state.project ||
    state.view !== "tasks" ||
    document.hidden ||
    $("dialog").open ||
    state.nextCursor != null ||
    state.tasks.length > 100 ||
    ["INPUT", "SELECT", "TEXTAREA"].includes(document.activeElement?.tagName)
  )
    return;
  polling = true;
  const serial = state.serial,
    project = state.project;
  try {
    const [taskRes, ticketRes] = await Promise.all([
      api("task.list", listParams()),
      api("session.ticket-list", { project_id: project }).catch(() => ({
        tickets: state.tickets,
      })),
    ]);
    const rows = taskRes.items;
    const tickets = ticketRes.tickets || [];
    if (
      serial !== state.serial ||
      state.project !== project ||
      $("dialog").open
    )
      return;
    const signature = (tasks) =>
      tasks.map((t) => [t.task_id, t.revision]).join(";");
    const ticketSig = (list) =>
      list.map((t) => [t.kind, t.ticket_id, t.state, t.revision]).join(";");
    if (
      signature(rows) !== signature(state.tasks) ||
      ticketSig(tickets) !== ticketSig(state.tickets)
    )
      await refresh(true);
  } catch (e) {
    showError(e);
  } finally {
    polling = false;
  }
}, 8000);
