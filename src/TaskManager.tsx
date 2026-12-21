import { memo, useMemo, useState, useCallback, useEffect, useRef } from "react";
import { ScrollView, View, useWindowDimensions } from "react-native";
import {
  Button,
  ButtonBase,
  InputBase,
  Tabs,
  Tab,
  Typography,
  Box
} from "@mui/material";
import type {
  LauncherApp,
  MobileSample,
  RunningProcess,
  TaskManagerModule
} from "./mobile";
import { Snackbar } from "ziran/mui/snackbar";
import { bytesText, fixed, timeText, mergeRows } from "./model";

const pages = ["Processes", "Performance", "Apps"];
const columns = ["Name", "PID", "State", "Memory"];
const limit = 16;
const percent = (n: number | undefined) => (n === undefined ? "—" : fixed(n) + "%");
const ram = (data: MobileSample) => (100 * (data.total - data.free)) / data.total;
const cpu = (data: MobileSample) =>
  data.cpu === undefined ? undefined : data.cpu / Math.max(1, data.cores);

function append(history: number[], value: number | undefined) {
  if (value === undefined) {
    return history;
  }
  const next = history.slice(-29);
  next.push(value);
  return next;
}

function nameOf(proc: RunningProcess, names: Record<string, string>) {
  const parts = proc.name.split(":");
  const title = names[parts[0]] ?? proc.label;
  return title === undefined
    ? proc.name
    : title + (parts.length > 1 ? " · " + parts[1] : "");
}

function stateName(raw: string) {
  if (raw.startsWith("cch-")) {
    return "Cached";
  }
  if (raw === "top-activity" || raw === "foreground") {
    return "Active";
  }
  if (raw === "started-services" || raw === "service") {
    return "Service";
  }
  if (raw === "previous") {
    return "Recent";
  }
  return raw;
}

function shorten(text: string, width: number) {
  return text.length > width ? text.slice(0, width - 1) + "…" : text;
}

function ordered(
  data: RunningProcess[],
  names: Record<string, string>,
  filter: string,
  column: string,
  reverse: boolean
) {
  const matches = data.filter(
    (item) =>
      !filter ||
      (
        nameOf(item, names) +
        " " +
        item.name +
        " " +
        item.id +
        " " +
        item.state +
        " " +
        stateName(item.state)
      )
        .toLowerCase()
        .includes(filter)
  );
  return mergeRows(matches, (left, right) => {
    let a = column === "PID" ? left.id : left.memory;
    let b = column === "PID" ? right.id : right.memory;
    let order = 0;
    if (column === "State") {
      const aState = stateName(left.state),
        bState = stateName(right.state);
      order = aState < bState ? -1 : aState > bState ? 1 : 0;
    } else if (column === "Name") {
      const first = nameOf(left, names).toLowerCase(),
        second = nameOf(right, names).toLowerCase();
      order = first < second ? -1 : first > second ? 1 : 0;
    } else if (a === undefined || b === undefined) {
      if (a !== b) {
        return a === undefined ? 1 : -1;
      }
    } else {
      order = a - b;
    }
    return order === 0 ? left.id - right.id : reverse ? -order : order;
  });
}

function Gauge({
  label,
  value,
  tone
}: {
  label: string;
  value: number | undefined;
  tone: string;
}) {
  return (
    <Box className="tm-gauge">
      <Typography component="span" className="tm-caption">
        {label}
      </Typography>
      <Typography component="span" className="tm-reading">
        {percent(value)}
      </Typography>
      <Box className="tm-track">
        <View
          style={{
            backgroundColor: tone,
            height: 4,
            width: Math.min(100, value ?? 0) + "%"
          }}
        />
      </Box>
    </Box>
  );
}

function History({
  title,
  values,
  tone
}: {
  title: string;
  values: number[];
  tone: string;
}) {
  return (
    <Box className="tm-history">
      <Box className="tm-line">
        <Typography component="span" className="tm-title">
          {title}
        </Typography>
        <Typography component="span" className="tm-reading">
          {percent(values[values.length - 1])}
        </Typography>
      </Box>
      <Box className="tm-chart">
        {values.map((v, i) => (
          <View
            key={i}
            style={{
              backgroundColor: tone,
              width: "3%",
              height: Math.min(100, v) + "%"
            }}
          />
        ))}
      </Box>
      <Typography component="span" className="tm-caption">
        {values.length === 0
          ? "Waiting for a reading"
          : String(values.length) + " latest samples  ·  0–100%"}
      </Typography>
    </Box>
  );
}

function Performance({
  data,
  load,
  memory
}: {
  data: MobileSample;
  load: number[];
  memory: number[];
}) {
  const { width } = useWindowDimensions();
  return (
    <ScrollView
      style={{ flex: 1, minHeight: 0, width: width }}
      contentContainerStyle={{
        width: width,
        padding: 16,
        gap: 18,
        alignItems: "stretch"
      }}
    >
      <History title={"App CPU · all cores"} values={load} tone="#008477" />
      <History title="Memory in use" values={memory} tone="#2e7d32" />
      {[
        ["Memory available", bytesText(data.free) + " / " + bytesText(data.total)],
        ["Memory pressure", data.low ? "Low memory" : "Normal"],
        [
          "Storage available",
          bytesText(data.available) + " / " + bytesText(data.storage)
        ],
        ["CPU cores", String(data.cores)],
        ["Uptime", timeText(Math.floor(data.uptime / 1000))],
        ["App memory (PSS)", data.pss === undefined ? "—" : bytesText(data.pss)],
        ["App CPU time", timeText(Math.floor(data.cpuTime / 1000))]
      ].map((entry) => (
        <Box key={entry[0]} className="tm-line">
          <Typography component="span" className="tm-grow tm-caption">
            {entry[0]}
          </Typography>
          <Typography component="span">{entry[1]}</Typography>
        </Box>
      ))}
    </ScrollView>
  );
}

interface RowProps {
  width: number;
  tab: string;
  start: number;
  count: number;
  names: Record<string, string>;
  appsMissing: boolean;
  pending?: boolean;
  error?: string;
  query: string;
  listing: boolean;
  filtered: LauncherApp[];
  processes: RunningProcess[];
  selection: string;
  choose: (key: string) => void;
  nameWidth: number;
}

interface ProcessRowProps {
  rowId: string;
  proc: RunningProcess;
  selected: boolean;
  choose: (id: string) => void;
  names: Record<string, string>;
  nameWidth: number;
}

const ProcessRow = memo(function ProcessRow({
  rowId,
  proc,
  selected,
  choose,
  names,
  nameWidth
}: ProcessRowProps) {
  return (
    <ButtonBase
      className={"tm-item" + (selected ? " tm-active" : "")}
      onClick={() => choose(selected ? "" : rowId)}
    >
      <Typography component="span" className="tm-Name tm-name">
        {shorten(nameOf(proc, names), nameWidth)}
      </Typography>
      <Typography component="span" className="tm-PID">
        {proc.id}
      </Typography>
      <Typography component="span" className="tm-State">
        {shorten(stateName(proc.state), 10)}
      </Typography>
      <Typography component="span" className="tm-Memory">
        {proc.memory === undefined ? "—" : bytesText(proc.memory)}
      </Typography>
    </ButtonBase>
  );
});

const Rows = memo(function Rows({
  width,
  tab,
  start,
  count,
  names,
  appsMissing,
  pending,
  error,
  query,
  listing,
  filtered,
  processes,
  selection,
  choose,
  nameWidth
}: RowProps) {
  return (
    <ScrollView
      key={tab + String(start)}
      style={{ flex: 1, minHeight: 0, width: width }}
      contentContainerStyle={{ width: width, alignItems: "stretch" }}
    >
      {count === 0 ? (
        <Typography component="span" className="tm-empty">
          {listing && appsMissing
            ? "Android could not list apps."
            : pending
              ? listing
                ? "Reading apps…"
                : error
                  ? "Check Usage Access and DUMP permission."
                  : "Reading processes…"
              : query
                ? "No matches"
                : "No visible entries"}
        </Typography>
      ) : null}
      {listing
        ? filtered.slice(start, start + limit).map((app) => (
            <ButtonBase
              key={app.id}
              className={"tm-item tm-app" + (selection === app.id ? " tm-active" : "")}
              onClick={() => choose(app.id)}
            >
              <Typography component="span" className="tm-name">
                {app.name}
              </Typography>
              <Typography component="span" className="tm-caption">
                {app.id}
              </Typography>
            </ButtonBase>
          ))
        : processes.slice(start, start + limit).map((proc) => {
            const key = String(proc.id) + "/" + proc.name;
            return (
              <ProcessRow
                key={key}
                rowId={key}
                proc={proc}
                selected={selection === key}
                choose={choose}
                names={names}
                nameWidth={nameWidth}
              />
            );
          })}
    </ScrollView>
  );
});

interface TaskManagerProps {
  width: number;
  standalone: boolean;
  monitor: TaskManagerModule;
  subscribe: (tick: () => boolean) => () => void;
}

export const TaskManager = memo(function TaskManager({
  width,
  standalone,
  monitor,
  subscribe
}: TaskManagerProps) {
  const [tab, setTab] = useState("Processes");
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState("Memory");
  const [desc, setDesc] = useState(true);
  const [offset, setOffset] = useState(0);
  const [selection, select] = useState("");
  const [confirm, ask] = useState(false);
  const [notice, setNotice] = useState("");
  const [apps, setApps] = useState<LauncherApp[] | "pending" | undefined>(() =>
    monitor.applications()
  );
  const [data, setData] = useState<MobileSample | undefined>(() => monitor.sample());
  const [load, setLoad] = useState<number[]>([]);
  const [memory, setMemory] = useState<number[]>([]);
  const [paused, setPaused] = useState(false);
  const last = useRef(Date.now());
  const names = useMemo<Record<string, string>>(() => {
    const labels: Record<string, string> = {};
    if (apps !== "pending" && apps !== undefined) {
      for (let i = 0; i < apps.length; i++) {
        labels[apps[i].id] = apps[i].name;
      }
    }
    return labels;
  }, [apps]);
  const filter = query.trim().toLowerCase();
  const listing = tab === "Apps";
  const filtered = useMemo<LauncherApp[]>(
    () =>
      listing && apps !== "pending" && apps !== undefined
        ? apps.filter((a) => (a.name + " " + a.id).toLowerCase().includes(filter))
        : [],
    [listing, apps, filter]
  );
  const processes = useMemo<RunningProcess[]>(
    () =>
      tab === "Processes" && data !== undefined
        ? ordered(data.processes, names, filter, sort, desc)
        : [],
    [tab, data?.processes, names, filter, sort, desc]
  );
  const pending = listing
    ? apps === "pending"
    : data?.inspection && data.sampleTime === undefined;
  const count = listing ? filtered.length : processes.length;
  const start = Math.min(offset, Math.max(0, Math.floor((count - 1) / limit) * limit));
  const selected = processes.find((p) => String(p.id) + "/" + p.name === selection);
  const packageId = listing
    ? selection
    : selected === undefined
      ? ""
      : selected.name.split(":")[0];
  const appName = names[packageId];
  const nameWidth = Math.max(6, Math.floor((width - 241) / 8));
  const choose = useCallback<(key: string) => void>((key: string) => {
    select(key);
    ask(false);
    setNotice("");
  }, []);
  function search(text: string) {
    setQuery(text);
    setOffset(0);
    choose("");
  }
  function refresh(force: boolean) {
    if (listing && force) {
      setApps(monitor.applications());
      return;
    }
    const sample = monitor.sample(force);
    if (sample !== undefined) {
      setLoad(append(load, cpu(sample)));
      setMemory(append(memory, ram(sample)));
    }
    setData(sample);
    last.current = Date.now();
  }
  function details() {
    if (packageId === "") {
      return null;
    }
    return (
      <Box className="tm-details">
        <Box className="tm-line">
          <Typography component="span" className="tm-title">
            {confirm ? "End background tasks?" : (appName ?? packageId)}
          </Typography>
          <Button onClick={() => choose("")}>Close</Button>
        </Box>
        {confirm ? (
          <Typography component="span">
            {"Android may restart " +
              appName +
              ". Unsaved background work may be lost."}
          </Typography>
        ) : (
          <Typography component="span" className="tm-caption">
            {selected === undefined
              ? packageId
              : selected.name + " · PID " + selected.id + " · " + selected.state}
          </Typography>
        )}
        {selected !== undefined && !confirm ? (
          <Typography component="span">
            {"PSS  " +
              (selected.memory === undefined ? "—" : bytesText(selected.memory))}
          </Typography>
        ) : null}
        {confirm ? (
          <Box className="tm-line">
            <Button onClick={() => ask(false)}>Cancel</Button>
            <Button
              color="error"
              variant="contained"
              onClick={() => {
                const sent = monitor.end(packageId);
                choose("");
                setNotice(
                  sent
                    ? "Background stop requested for " + appName + "."
                    : "Android rejected the request."
                );
                refresh(true);
              }}
            >
              End background tasks
            </Button>
          </Box>
        ) : appName !== undefined ? (
          <Box className="tm-line">
            <Button
              onClick={() =>
                setNotice(monitor.open(packageId) ? "" : "Unable to open app.")
              }
            >
              Open
            </Button>
            <Button
              onClick={() =>
                setNotice(monitor.settings(packageId) ? "" : "App info unavailable.")
              }
            >
              App info
            </Button>
            {data?.canEnd && packageId !== data.packageName ? (
              <Button color="error" onClick={() => ask(true)}>
                End task
              </Button>
            ) : null}
          </Box>
        ) : null}
      </Box>
    );
  }
  function table() {
    return (
      <Box className="tm-table">
        <Box className={listing ? "tm-search tm-app-search" : "tm-search"}>
          <InputBase
            aria-label={listing ? "Search apps" : "Search processes"}
            placeholder={listing ? "Search apps" : "Search name, PID or state"}
            value={query}
            onChange={(event) => search(event.target.value)}
          />
          {query !== "" ? (
            <Button onClick={() => search("")}>Clear</Button>
          ) : (
            <Typography component="span" className="tm-caption">
              {pending
                ? !listing && data?.error
                  ? "Unavailable"
                  : "Reading…"
                : String(count) + (listing ? " apps" : " processes")}
            </Typography>
          )}
        </Box>
        {!listing ? (
          <Box className="tm-columns">
            {columns.map((col) => (
              <ButtonBase
                key={col}
                className={"tm-heading tm-" + col + (sort === col ? " tm-sorted" : "")}
                onClick={() => {
                  setDesc(col === sort ? !desc : col !== "Name");
                  setSort(col);
                  setOffset(0);
                }}
              >
                <Typography component="span">
                  {col + (sort === col ? (desc ? " ↓" : " ↑") : "")}
                </Typography>
              </ButtonBase>
            ))}
          </Box>
        ) : null}
        <Rows
          width={width}
          tab={tab}
          start={start}
          count={count}
          names={names}
          appsMissing={apps === undefined}
          pending={pending}
          error={listing ? undefined : data?.error}
          query={query}
          listing={listing}
          filtered={filtered}
          processes={processes}
          selection={selection}
          choose={choose}
          nameWidth={nameWidth}
        />
        {selection !== "" ? details() : null}
        {count > limit ? (
          <Box className="tm-footer">
            <Button
              disabled={start === 0}
              onClick={() => {
                choose("");
                setOffset(start - limit);
              }}
            >
              Previous
            </Button>
            <Typography component="span" className="tm-caption">
              {String(start + 1) +
                "–" +
                Math.min(start + limit, count) +
                " of " +
                count}
            </Typography>
            <Button
              disabled={start + limit >= count}
              onClick={() => {
                choose("");
                setOffset(start + limit);
              }}
            >
              Next
            </Button>
          </Box>
        ) : null}
      </Box>
    );
  }
  useEffect(() => {
    let nextApps = 0;
    let nextReport = 0;
    return subscribe(() => {
      const now = Date.now();
      let updated = false;
      if (apps === "pending" && now >= nextApps) {
        nextApps = now + 200;
        const result = monitor.applications(false);
        if (result !== "pending") {
          setApps(result);
          updated = true;
        }
      }
      if (
        listing ||
        (paused && !data?.reading) ||
        now - last.current < (data?.reading ? 450 : 2000)
      ) {
        return updated;
      }
      // A still-running Android report has no new rows. Avoid rebuilding the
      // table for progress polls, while keeping live counters on their cadence.
      if (data?.reading && (paused || now - last.current < 2000)) {
        if (now < nextReport) {
          return updated;
        }
        nextReport = now + 450;
        if (monitor.reportPending()) {
          return updated;
        }
      }
      refresh(false);
      return true;
    });
  });
  const problem = listing
    ? ""
    : data === undefined
      ? "Android could not read system activity."
      : (data.error ??
        (data.inspection
          ? ""
          : "Limited to this app. Full reports require DUMP permission and Usage Access."));
  return (
    <Box className="tm-root mui-compact">
      <Box className="tm-bar">
        <Typography className="tm-grow" variant="h6">
          {standalone
            ? "Task Manager"
            : listing
              ? "Installed apps"
              : paused
                ? "Paused"
                : "Live activity"}
        </Typography>
        {!listing ? (
          <Button
            onClick={() => {
              if (paused) {
                refresh(true);
              }
              setPaused(!paused);
            }}
          >
            {paused ? "Resume" : "Pause"}
          </Button>
        ) : null}
        <Button
          variant="outlined"
          onClick={() => {
            setNotice("");
            refresh(true);
          }}
        >
          Refresh
        </Button>
      </Box>
      <Tabs
        className="tm-tabs"
        value={tab}
        onChange={(_, name) => {
          if (name !== tab) {
            setTab(name);
            search("");
          }
        }}
      >
        {pages.map((name) => (
          <Tab key={name} value={name} label={name} />
        ))}
      </Tabs>
      <Snackbar
        id="tm-problem"
        open={() => problem !== ""}
        message={() => problem}
        autoHideDuration={8000}
      />
      <Snackbar
        id="tm-paused"
        open={() => !listing && data !== undefined && paused}
        message={() => "Updates paused"}
      />
      <Snackbar
        id="tm-notice"
        open={() => notice !== ""}
        message={() => notice}
        autoHideDuration={6000}
        onClose={() => setNotice("")}
      />
      {tab === "Processes" && data !== undefined ? (
        <Box className="tm-gauges">
          <Gauge label={"App CPU"} value={cpu(data)} tone="#008477" />
          <Gauge label="Memory" value={ram(data)} tone="#2e7d32" />
          <Gauge
            label="Storage"
            value={(100 * (data.storage - data.available)) / data.storage}
            tone="#ed6c02"
          />
        </Box>
      ) : null}
      {tab === "Performance" ? (
        data !== undefined ? (
          <Performance data={data} load={load} memory={memory} />
        ) : null
      ) : (
        table()
      )}
    </Box>
  );
});
