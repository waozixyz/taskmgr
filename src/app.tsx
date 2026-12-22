import { close, focus, service, signal, viewport } from "ziran";
import { Snackbar } from "ziran/mui/snackbar";
import { Menu } from "ziran/mui/menu";
import type { MenuItem } from "ziran/mui/menu";
import { Tabs, TabPanel } from "ziran/mui/tabs";
import { Dialog, DialogActions, DialogBody } from "ziran/ui/dialog";
import { VirtualList } from "ziran/ui/virtual-list";
import type { KeyEvent } from "ziran";
import {
  fixed,
  gpuShare,
  memoryText,
  orderRows,
  parseSnapshot,
  processId,
  rowsFor,
  timeText,
  windowMembers
} from "./model";
import type { Application, Column, Graphics, Process, Row, Snapshot } from "./model";
import "./taskmgr.css";

const command = service("taskmgr");
const active = signal("processes");
const menu = signal("");
const filter = signal("");
const grouped = signal(true);
const column = signal<Column>("memory");
const descending = signal(true);
const every = signal(1000);
const confirming = signal(true);
const kernelTimes = signal(true);
const commitPeak = signal(0);
let standalone = false;
let tabChosen = false;
const sample = signal<Snapshot | undefined>(undefined);

interface Reading {
  cpu: number;
  kernel: number;
  memory: number;
  total: number;
  swap: number;
  swapTotal: number;
  graphics: Graphics[];
}

const history = signal<Reading[]>([]);
const selection = signal("");
const expanded = signal<string[]>([]);
const dialog = signal("");
const input = signal("");
const notice = signal("");
const readProblem = signal("");
const visible = signal<Row[]>([]);
const ending = signal<Process[]>([]);
let last = 0;

const sections = [
  { id: "applications", label: "Applications" },
  { id: "processes", label: "Processes" },
  { id: "performance", label: "Performance" }
];
const columns: { id: Column; label: string }[] = [
  { id: "name", label: "Image Name" },
  { id: "pid", label: "PID" },
  { id: "cpu", label: "CPU" },
  { id: "seconds", label: "CPU Time" },
  { id: "memory", label: "Memory" }
];

function showRows(): void {
  const current = sample.value;
  if (current === undefined) {
    return;
  }
  visible.value = orderRows(
    rowsFor(current.processes, filter.value, grouped.value),
    column.value,
    descending.value
  );
}

function refresh(): void {
  last = Date.now();
  const source = command("snapshot");
  if (source === undefined) {
    readProblem.value = "Task Manager requires the Linux host provider.";
    return;
  }
  const next = parseSnapshot(source);
  if (next === undefined) {
    readProblem.value = source;
    return;
  }
  readProblem.value = "";
  sample.value = next;
  if (next.commit > commitPeak.value) {
    commitPeak.value = next.commit;
  }
  const recent: Reading[] = [];
  for (let i = Math.max(0, history.value.length - 59); i < history.value.length; i++) {
    recent.push(history.value[i]);
  }
  recent.push({
    cpu: next.cpu,
    kernel: next.kernel,
    memory: next.memory,
    total: next.total,
    swap: next.swap,
    swapTotal: next.swapTotal,
    graphics: next.graphics
  });
  history.value = recent;
  showRows();
}

export function runStandalone(): void {
  standalone = true;
}

function frame(): boolean {
  if (!tabChosen) {
    tabChosen = true;
    if (standalone) {
      focus("taskmgr-root");
    }
    const tab = command("tab");
    if (tab === "applications" || tab === "processes" || tab === "performance") {
      active.value = tab;
    }
  }
  const now = Date.now();
  if (last === 0 || (every.value > 0 && (now < last || now - last >= every.value))) {
    refresh();
    return true;
  }
  return false;
}

function move(tab: string): void {
  if (active.value !== tab) {
    active.value = tab;
    selection.value = "";
  }
}

function sort(by: Column): void {
  descending.value =
    by === column.value ? !descending.value : by !== "name" && by !== "pid";
  column.value = by;
  showRows();
}

function flipGroup(): void {
  grouped.value = !grouped.value;
  expanded.value = [];
  selection.value = "";
  showRows();
}

function isExpanded(id: string): boolean {
  const opened = expanded.value;
  for (let i = 0; i < opened.length; i++) {
    if (opened[i] === id) {
      return true;
    }
  }
  return false;
}

function toggle(id: string): void {
  const current = expanded.value;
  const states: string[] = [];
  for (let i = 0; i < current.length; i++) {
    if (current[i] !== id) {
      states.push(current[i]);
    }
  }
  if (states.length === current.length) {
    states.push(id);
  }
  expanded.value = states;
}

function openRun(): void {
  input.value = "";
  dialog.value = "run";
  focus("taskmgr-command");
}

function run(): void {
  const request = input.value.trim();
  if (request !== "" && request.length <= 4000) {
    const result = command(`run\t${request}`);
    notice.value =
      result === "ok" ? "Command started." : (result ?? "Could not start command.");
    dialog.value = "";
    refresh();
  }
}

function selectedProcesses(): Process[] {
  const current = sample.value;
  if (current === undefined || !selection.value) {
    return [];
  }
  const groups = visible.value;
  for (let i = 0; i < groups.length; i++) {
    const group = groups[i];
    const matchesGroup = group.id === selection.value;
    if (matchesGroup || isExpanded(group.id)) {
      const found: Process[] = [];
      for (let j = 0; j < group.members.length; j++) {
        const row = group.members[j];
        if (
          row.pid > 1 &&
          row.pid !== current.host &&
          (matchesGroup || processId(row) === selection.value)
        ) {
          found.push(row);
        }
      }
      if (found.length > 0) {
        return found;
      }
    }
  }
  return [];
}

function confirmEnd(): void {
  const members = selectedProcesses();
  if (members.length > 0) {
    ending.value = members;
    if (confirming.value) {
      dialog.value = "end";
    } else {
      end();
    }
  }
}

function endLabel(): string {
  const groups = visible.value;
  for (let i = 0; i < groups.length; i++) {
    if (groups[i].id === selection.value && groups[i].members.length > 1) {
      return "End Group";
    }
  }
  return "End Process";
}

function endTitle(): string {
  return ending.value.length > 1 ? "End Group" : "End Process";
}

function end(): void {
  const members = ending.value;
  let ended = 0;
  let failure = "";
  for (let i = 0; i < members.length; i++) {
    const item = members[i];
    const result = command(`end\t${item.pid}\t${item.start}`);
    if (result === "ok") {
      ended++;
    } else {
      failure = result ?? "Could not end process.";
    }
  }
  notice.value =
    failure === ""
      ? `End requested for ${ended} ${ended === 1 ? "process" : "processes"}.`
      : `${ended} ended. ${failure}`;
  dialog.value = "";
  ending.value = [];
  selection.value = "";
  refresh();
}

function selectedWindow(): Application | undefined {
  const current = sample.value;
  if (current !== undefined) {
    for (let i = 0; i < current.windows.length; i++) {
      const window = current.windows[i];
      if (`window:${window.id}` === selection.value) {
        return window;
      }
    }
  }
  return undefined;
}

function windowCommand(operation: string): void {
  const current = selectedWindow();
  if (current !== undefined) {
    const result = command(`${operation}\t${current.id}`);
    notice.value =
      result === "ok" ? "" : (result ?? "Window controls are unavailable.");
  }
}

function selectItem(id: string): void {
  if (id === "run") {
    openRun();
  } else if (id === "refresh") {
    refresh();
  } else if (id === "group") {
    flipGroup();
  } else if (id === "confirm") {
    confirming.value = !confirming.value;
  } else if (id === "kernel") {
    kernelTimes.value = !kernelTimes.value;
  } else if (id === "exit") {
    close();
  } else if (id === "about") {
    dialog.value = "about";
  } else {
    every.value = Number(id);
    if (every.value > 0) {
      refresh();
    }
  }
}

function menuBar() {
  const groups: { id: string; title: string; items: () => MenuItem[] }[] = [
    {
      id: "file",
      title: "File",
      items: () =>
        standalone
          ? [
              { id: "run", label: "Run New Task…" },
              { id: "exit", label: "Exit Task Manager" }
            ]
          : [{ id: "run", label: "Run New Task…" }]
    },
    {
      id: "options",
      title: "Options",
      items: () => [
        {
          id: "confirm",
          label: "Confirm Before Ending Processes",
          kind: "checkbox",
          checked: confirming.value
        },
        {
          id: "group",
          label: "Group Processes",
          kind: "checkbox",
          checked: grouped.value
        }
      ]
    },
    {
      id: "view",
      title: "View",
      items: () => [
        { id: "refresh", label: "Refresh Now (F5)" },
        { id: "separator", label: "", kind: "separator" },
        {
          id: "500",
          label: "High (0.5 s)",
          kind: "radio",
          checked: every.value === 500
        },
        {
          id: "1000",
          label: "Normal (1 s)",
          kind: "radio",
          checked: every.value === 1000
        },
        {
          id: "4000",
          label: "Low (4 s)",
          kind: "radio",
          checked: every.value === 4000
        },
        { id: "0", label: "Paused", kind: "radio", checked: every.value === 0 },
        { id: "separator", label: "", kind: "separator" },
        {
          id: "kernel",
          label: "Show Kernel Times",
          kind: "checkbox",
          checked: kernelTimes.value
        }
      ]
    },
    {
      id: "help",
      title: "Help",
      items: () => [{ id: "about", label: "About Task Manager" }]
    }
  ];
  return (
    <nav className="taskmgr-menu" aria-label="Task Manager menu">
      {groups.map((group) => (
        <Menu
          id={`taskmgr-${group.id}`}
          label={() => group.title}
          items={group.items}
          open={() => menu.value === group.id}
          placement="bottom-start"
          onOpenChange={(open) => {
            menu.value = open ? group.id : "";
          }}
          onSelect={selectItem}
          width={285}
        />
      ))}
    </nav>
  );
}

function keys(event: KeyEvent): boolean {
  if (event.key === "F5") {
    refresh();
    return true;
  }
  if (event.ctrlKey && event.key === "Tab") {
    const index =
      active.value === "applications" ? 0 : active.value === "processes" ? 1 : 2;
    move(sections[(index + (event.shiftKey ? 2 : 1)) % sections.length].id);
    return true;
  }
  if (event.ctrlKey && (event.key === "1" || event.key === "2" || event.key === "3")) {
    move(sections[Number(event.key) - 1].id);
    return true;
  }
  if (event.ctrlKey && event.key.toUpperCase() === "R") {
    openRun();
    return true;
  }
  if (
    event.key === "Delete" &&
    active.value === "processes" &&
    selection.value !== "" &&
    dialog.value === ""
  ) {
    confirmEnd();
    return ending.value.length > 0;
  }
  return false;
}

export function processLine(row: Row, child: boolean) {
  const many = !child && row.members.length > 1;
  return (
    <div
      className={child ? "taskmgr-line taskmgr-child" : "taskmgr-line"}
      data-selected={selection.value === row.id ? "true" : "false"}
    >
      <div className="taskmgr-name">
        <button
          when={many}
          aria-label={isExpanded(row.id) ? "Collapse group" : "Expand group"}
          className="taskmgr-chevron"
          onClick={() => toggle(row.id)}
        >
          {isExpanded(row.id) ? "−" : "+"}
        </button>
        <button
          className="taskmgr-row-name"
          onClick={() => {
            selection.value = row.id;
          }}
        >
          <span className="taskmgr-label">
            {many ? `${row.name} (${row.members.length})` : row.name}
          </span>
        </button>
      </div>
      <p className="taskmgr-pid">{many ? "—" : String(row.pid)}</p>
      <p className="taskmgr-cpu">{fixed(row.cpu)}%</p>
      <p className="taskmgr-seconds">{timeText(row.seconds)}</p>
      <p className="taskmgr-memory">{memoryText(row.memory)}</p>
    </div>
  );
}

interface ListedProcess {
  row: Row;
  child: boolean;
}

function processEntries(): ListedProcess[] {
  const items: ListedProcess[] = [];
  const rows = visible.value;
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    items.push({ row, child: false });
    if (row.members.length > 1 && isExpanded(row.id)) {
      for (let j = 0; j < row.members.length; j++) {
        const member = row.members[j];
        items.push({
          row: {
            id: processId(member),
            name: member.name,
            pid: member.pid,
            cpu: member.cpu,
            memory: member.memory,
            seconds: member.seconds,
            members: [member]
          },
          child: true
        });
      }
    }
  }
  return items;
}

function ProcessList() {
  const items = processEntries();
  return VirtualList({
    id: "taskmgr-rows",
    count: () => items.length,
    rowHeight: 28,
    rowKey: (index) => items[index].row.id,
    render: (index) => processLine(items[index].row, items[index].child)
  });
}

function Processes() {
  return (
    <div className="taskmgr-panel">
      <div className="taskmgr-toolbar">
        <input
          id="taskmgr-filter"
          type="search"
          placeholder="Filter by image name or PID"
          aria-label="Filter processes"
          value={filter.value}
          onInput={(value) => {
            filter.value = value;
            showRows();
          }}
        />
        <button onClick={flipGroup}>
          {grouped.value ? "Ungroup" : "Group by image name"}
        </button>
      </div>
      <div className="taskmgr-line taskmgr-columns">
        {columns.map((item) => (
          <button className={`taskmgr-${item.id}`} onClick={() => sort(item.id)}>
            <span className="taskmgr-label">
              {item.label}
              {column.value === item.id ? (descending.value ? " ▾" : " ▴") : ""}
            </span>
          </button>
        ))}
      </div>
      <div className="taskmgr-scroll" id="taskmgr-process-scroll">
        {ProcessList()}
        <p when={visible.value.length === 0} className="taskmgr-empty">
          No matching processes.
        </p>
      </div>
      <div className="taskmgr-actions">
        <button
          className="taskmgr-danger"
          disabled={selectedProcesses().length === 0}
          onClick={confirmEnd}
        >
          {endLabel()}
        </button>
      </div>
    </div>
  );
}

interface WindowTotals {
  members: Process[];
  cpu: number;
  memory: number;
  gpu: number;
}

function windowTotals(current: Snapshot, item: Application): WindowTotals {
  const members = windowMembers(current.processes, current.windows, item.pid);
  let cpu = 0;
  let memory = 0;
  for (let i = 0; i < current.processes.length; i++) {
    if (current.processes[i].pid === item.pid) {
      cpu += current.processes[i].cpu;
      memory += current.processes[i].memory;
    }
  }
  for (let i = 0; i < members.length; i++) {
    cpu += members[i].cpu;
    memory += members[i].memory;
  }
  return { members, cpu, memory, gpu: gpuShare(current, item.pid, members) };
}

function shareText(value: number): string {
  return `${value < 10 ? fixed(value) : String(Math.round(value))}%`;
}

function Applications() {
  const current = sample.value;
  return (
    <div className="taskmgr-panel">
      <div className="taskmgr-line taskmgr-application taskmgr-columns">
        <p className="taskmgr-name">Task</p>
        <p className="taskmgr-pid">PID</p>
        <p className="taskmgr-cpu">CPU</p>
        <p className="taskmgr-memory">Memory</p>
        <p className="taskmgr-share" when={current !== undefined && current.gpuShares}>
          GPU
        </p>
      </div>
      <div className="taskmgr-scroll">
        {current !== undefined &&
          current.windows.map((item) => {
            const id = `window:${item.id}`;
            const totals = windowTotals(current, item);
            const nested = isExpanded(id) ? totals.members : [];
            return (
              <div key={id}>
                <div
                  className="taskmgr-line taskmgr-application"
                  data-selected={selection.value === id ? "true" : "false"}
                >
                  <div className="taskmgr-name">
                    <button
                      when={item.pid > 0}
                      className="taskmgr-chevron"
                      aria-label={
                        isExpanded(id) ? "Hide child processes" : "Show child processes"
                      }
                      onClick={() => toggle(id)}
                    >
                      {isExpanded(id) ? "−" : "+"}
                    </button>
                    <button
                      className="taskmgr-row-name"
                      onClick={() => {
                        selection.value = id;
                      }}
                    >
                      <span className="taskmgr-label">{item.name}</span>
                    </button>
                  </div>
                  <p className="taskmgr-pid">{item.pid > 0 ? String(item.pid) : "-"}</p>
                  <p className="taskmgr-cpu">
                    {item.pid > 0 ? `${fixed(totals.cpu)}%` : "-"}
                  </p>
                  <p className="taskmgr-memory">
                    {item.pid > 0 ? memoryText(totals.memory) : "-"}
                  </p>
                  <p className="taskmgr-share" when={current.gpuShares}>
                    {item.pid > 0 ? shareText(totals.gpu) : "-"}
                  </p>
                </div>
                {nested.map((child) => (
                  <div
                    key={processId(child)}
                    className="taskmgr-line taskmgr-application taskmgr-child"
                  >
                    <p className="taskmgr-name">{child.name}</p>
                    <p className="taskmgr-pid">{child.pid}</p>
                    <p className="taskmgr-cpu">{`${fixed(child.cpu)}%`}</p>
                    <p className="taskmgr-memory">{memoryText(child.memory)}</p>
                    <p className="taskmgr-share" when={current.gpuShares}>
                      {shareText(current.gpu[String(child.pid)] ?? 0)}
                    </p>
                  </div>
                ))}
                <p
                  when={isExpanded(id) && nested.length === 0}
                  className="taskmgr-empty"
                >
                  No child processes.
                </p>
              </div>
            );
          })}
        <p
          when={current !== undefined && current.windows.length === 0}
          className="taskmgr-empty"
        >
          {current !== undefined && current.windowsAvailable
            ? "No open applications."
            : "Application windows require an X11 window manager."}
        </p>
      </div>
      <div className="taskmgr-actions">
        <button
          disabled={selectedWindow() === undefined}
          onClick={() => windowCommand("activate")}
        >
          Switch To
        </button>
        <button
          disabled={selectedWindow() === undefined}
          onClick={() => windowCommand("close")}
        >
          End Task
        </button>
        <button onClick={openRun}>New Task…</button>
      </div>
    </div>
  );
}

function ratio(used: number, total: number): number {
  return total > 0 ? (used * 100) / total : 0;
}

function graph(
  title: string,
  reading: string,
  get: (point: Reading) => number | undefined,
  kernel = false
) {
  const points = history.value;
  return (
    <section className="taskmgr-chart">
      <p>{title}</p>
      <p className="taskmgr-reading">{reading}</p>
      <div
        className="taskmgr-history"
        role="img"
        aria-label={`${title}, ${reading}, last ${points.length} samples`}
      >
        {points.map((point) => {
          const value = get(point);
          return (
            <div className="taskmgr-track">
              <div
                when={value !== undefined}
                className="taskmgr-bar"
                style={`height:${Math.min(100, value ?? 0)}%`}
              />
              <div
                when={kernel}
                className="taskmgr-kernel"
                style={`height:${Math.min(100, point.kernel)}%`}
              />
            </div>
          );
        })}
      </div>
    </section>
  );
}

function graphicsFor(reading: Reading, id: string): Graphics | undefined {
  for (let i = 0; i < reading.graphics.length; i++) {
    if (reading.graphics[i].id === id) {
      return reading.graphics[i];
    }
  }
  return undefined;
}

function Performance() {
  const current = sample.value;
  if (current === undefined) {
    return <div className="taskmgr-panel" />;
  }
  let threads = 0;
  for (let i = 0; i < current.processes.length; i++) {
    threads += current.processes[i].threads;
  }
  return (
    <div className="taskmgr-panel taskmgr-performance" id="taskmgr-performance">
      <div className="taskmgr-charts">
        {graph(
          "CPU",
          kernelTimes.value
            ? `${fixed(current.cpu)}% · ${fixed(current.kernel)}% kernel`
            : `${fixed(current.cpu)}%`,
          (point) => point.cpu,
          kernelTimes.value
        )}
        {graph(
          "Physical memory",
          `${memoryText(current.memory)} / ${memoryText(current.total)}`,
          (point) => ratio(point.memory, point.total)
        )}
        {graph(
          "Swap",
          current.swapTotal > 0
            ? `${memoryText(current.swap)} / ${memoryText(current.swapTotal)}`
            : "Disabled",
          (point) =>
            point.swapTotal > 0 ? ratio(point.swap, point.swapTotal) : undefined
        )}
        {current.graphics.map((card) => (
          <div key={card.id} className="taskmgr-gpu">
            {graph(
              `GPU ${card.id}`,
              card.busy === undefined ? "n/a" : `${card.busy}%`,
              (point) => {
                const item = graphicsFor(point, card.id);
                return item === undefined ? undefined : item.busy;
              }
            )}
            {graph(
              `GPU memory ${card.id}`,
              card.total === 0
                ? "n/a"
                : `${memoryText(card.memory)} / ${memoryText(card.total)}`,
              (point) => {
                const item = graphicsFor(point, card.id);
                return item === undefined || item.total === 0
                  ? undefined
                  : ratio(item.memory, item.total);
              }
            )}
          </div>
        ))}
        <section className="taskmgr-chart">
          <p>System</p>
          <p>{`Logical CPUs: ${current.cores}`}</p>
          <p>{`Processes: ${current.count}`}</p>
          <p>{`Threads: ${threads}`}</p>
        </section>
        <section className="taskmgr-chart">
          <p>Physical memory</p>
          <p>{`Physical total: ${memoryText(current.total)}`}</p>
          <p>{`Physical available: ${memoryText(current.total - current.memory)}`}</p>
          <p>{`System cache: ${memoryText(current.cache)}`}</p>
        </section>
        <section className="taskmgr-chart">
          <p>Commit charge</p>
          <p>{`Commit total: ${memoryText(current.commit)}`}</p>
          <p>{`Commit limit: ${memoryText(current.commitLimit)}`}</p>
          <p>{`Commit peak: ${memoryText(commitPeak.value)}`}</p>
        </section>
        <section className="taskmgr-chart">
          <p>Kernel memory</p>
          <p>{`Kernel total: ${memoryText(current.kernelPaged + current.kernelNonpaged)}`}</p>
          <p>{`Kernel paged: ${memoryText(current.kernelPaged)}`}</p>
          <p>{`Kernel nonpaged: ${memoryText(current.kernelNonpaged)}`}</p>
        </section>
      </div>
      <p when={current.graphics.length === 0} className="taskmgr-empty">
        GPU and video memory counters are unavailable.
      </p>
    </div>
  );
}

function dismiss(): void {
  dialog.value = "";
  ending.value = [];
}

function Dialogs() {
  return (
    <div>
      <Dialog
        id="taskmgr-run"
        open={() => dialog.value === "run"}
        label={() => "Run New Task"}
        width={() => 440}
        onCancel={dismiss}
      >
        <DialogBody>
          <h2>Run New Task</h2>
          <label for="taskmgr-command">Shell command</label>
          <input
            id="taskmgr-command"
            value={input.value}
            onInput={(value) => {
              input.value = value;
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                run();
                return true;
              }
              return false;
            }}
          />
        </DialogBody>
        <DialogActions>
          <button onClick={dismiss}>Cancel</button>
          <button disabled={input.value.trim() === ""} onClick={run}>
            Run
          </button>
        </DialogActions>
      </Dialog>
      <Dialog
        id="taskmgr-end"
        open={() => dialog.value === "end"}
        label={endTitle}
        width={() => 440}
        onCancel={dismiss}
      >
        <DialogBody>
          <h2>{endTitle()}</h2>
          <p>
            {ending.value.length === 1
              ? `End ${ending.value[0].name} (PID ${ending.value[0].pid})?`
              : `End ${ending.value.length} processes?`}{" "}
            Unsaved changes may be lost.
          </p>
        </DialogBody>
        <DialogActions>
          <button onClick={dismiss}>Cancel</button>
          <button className="taskmgr-danger" onClick={end}>
            {endTitle()}
          </button>
        </DialogActions>
      </Dialog>
      <Dialog
        id="taskmgr-about"
        open={() => dialog.value === "about"}
        label={() => "About Task Manager"}
        width={() => 400}
        onCancel={dismiss}
      >
        <DialogBody>
          <h2>Task Manager</h2>
          <p>Monitor applications, processes, and system performance.</p>
          <p>
            Ctrl+1, Ctrl+2 and Ctrl+3 open Applications, Processes and Performance;
            Ctrl+Tab and Ctrl+Shift+Tab cycle tabs. F5 refreshes the list. Ctrl+R opens
            Run New Task.
          </p>
        </DialogBody>
        <DialogActions>
          <button onClick={dismiss}>Close</button>
        </DialogActions>
      </Dialog>
    </div>
  );
}

export function hostedView() {
  const area = viewport();
  return (
    <main
      className="taskmgr"
      id="taskmgr-root"
      tabIndex={-1}
      style={`height:${area.height}px`}
      onFrame={frame}
      onKeyDown={keys}
    >
      {menuBar()}
      <Tabs
        id="taskmgr-tabs"
        label={() => "Task Manager views"}
        items={() => sections}
        value={() => active.value}
        onChange={move}
      />
      <TabPanel tabs="taskmgr-tabs" value="applications" selected={() => active.value}>
        {active.value === "applications" ? Applications() : null}
      </TabPanel>
      <TabPanel tabs="taskmgr-tabs" value="processes" selected={() => active.value}>
        {active.value === "processes" ? Processes() : null}
      </TabPanel>
      <TabPanel tabs="taskmgr-tabs" value="performance" selected={() => active.value}>
        {active.value === "performance" ? Performance() : null}
      </TabPanel>
      <p className="taskmgr-status" id="taskmgr-status">
        {sample.value === undefined
          ? ""
          : `${sample.value.count} processes · CPU ${fixed(sample.value.cpu)}% · Memory ${fixed(ratio(sample.value.memory, sample.value.total))}%${every.value === 0 ? " · Paused" : ""}`}
      </p>
      <Dialogs />
      <Snackbar
        id="taskmgr-read-problem"
        open={() => readProblem.value !== ""}
        message={() => readProblem.value}
        autoHideDuration={8000}
      />
      <Snackbar
        id="taskmgr-notice"
        open={() => notice.value !== ""}
        message={() => notice.value}
        autoHideDuration={6000}
        onClose={() => {
          notice.value = "";
        }}
      />
    </main>
  );
}
