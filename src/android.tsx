import { memo, useMemo, useState, useCallback } from "react";
import {
  AppRegistry,
  renderApplication,
  Text,
  TextInput,
  Pressable,
  ScrollView,
  View,
  useWindowDimensions
} from "react-native";
import { Button, Tabs, Tab, Typography } from "@mui/material";
import { monitor } from "./mobile";
import type { LauncherApp, MobileSample, RunningProcess } from "./mobile";
import { bytesText, fixed, timeText, mergeRows } from "./model";
import "./android.css";

const row = { flexDirection: "row", alignItems: "center" };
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
    <View className="tm-gauge">
      <Text className="tm-caption">{label}</Text>
      <Text className="tm-reading">{percent(value)}</Text>
      <View className="tm-track">
        <View
          className={tone}
          style={{ height: 4, width: Math.min(100, value ?? 0) + "%" }}
        />
      </View>
    </View>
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
    <View className="tm-history">
      <View style={row}>
        <Text className="tm-title">{title}</Text>
        <Text className="tm-reading">{percent(values[values.length - 1])}</Text>
      </View>
      <View
        className="tm-chart"
        style={{
          flexDirection: "row",
          alignItems: "flex-end",
          justifyContent: "flex-end"
        }}
      >
        {values.map((v, i) => (
          <View
            key={i}
            className={tone}
            style={{ width: "3%", height: Math.min(100, v) + "%" }}
          />
        ))}
      </View>
      <Text className="tm-caption">
        {values.length === 0
          ? "Waiting for a reading"
          : String(values.length) + " latest samples  ·  0–100%"}
      </Text>
    </View>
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
  const area = useWindowDimensions();
  return (
    <ScrollView
      style={{ flex: 1, minHeight: 0, width: area.width }}
      contentContainerStyle={{
        width: area.width,
        padding: 16,
        gap: 18,
        alignItems: "stretch"
      }}
    >
      <History title={"App CPU · all cores"} values={load} tone="tm-blue" />
      <History title="Memory in use" values={memory} tone="tm-green" />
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
        <View key={entry[0]} style={row}>
          <Text className="tm-grow tm-caption">{entry[0]}</Text>
          <Text>{entry[1]}</Text>
        </View>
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
        <Text className="tm-empty">
          {listing && appsMissing
            ? "Android could not list apps."
            : pending
              ? error
                ? "Check Usage Access and DUMP permission."
                : "Reading processes…"
              : query
                ? "No matches"
                : "No visible entries"}
        </Text>
      ) : null}
      {listing
        ? filtered.slice(start, start + limit).map((app) => (
            <Pressable
              key={app.id}
              className={"tm-item tm-app" + (selection === app.id ? " tm-active" : "")}
              onPress={() => choose(app.id)}
            >
              <Text className="tm-name">{app.name}</Text>
              <Text className="tm-caption">{app.id}</Text>
            </Pressable>
          ))
        : processes.slice(start, start + limit).map((proc) => {
            const key = String(proc.id) + "/" + proc.name;
            return (
              <Pressable
                key={key}
                className={"tm-item" + (selection === key ? " tm-active" : "")}
                onPress={() => choose(selection === key ? "" : key)}
              >
                <Text className="tm-Name tm-name">
                  {shorten(nameOf(proc, names), nameWidth)}
                </Text>
                <Text className="tm-PID">{proc.id}</Text>
                <Text className="tm-State">{shorten(stateName(proc.state), 10)}</Text>
                <Text className="tm-Memory">
                  {proc.memory === undefined ? "—" : bytesText(proc.memory)}
                </Text>
              </Pressable>
            );
          })}
    </ScrollView>
  );
});
let standalone = false;

export function standaloneView() {
  standalone = true;
  return hostedView();
}

const TaskManager = memo(function TaskManager(area: { width: number; height: number }) {
  const [tab, setTab] = useState("Processes");
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState("Memory");
  const [desc, setDesc] = useState(true);
  const [offset, setOffset] = useState(0);
  const [selection, select] = useState("");
  const [confirm, ask] = useState(false);
  const [notice, setNotice] = useState("");
  const [apps, setApps] = useState<LauncherApp[] | undefined>(() =>
    monitor.applications()
  );
  const [data, setData] = useState<MobileSample | undefined>(() => monitor.sample());
  const [load, setLoad] = useState<number[]>([]);
  const [memory, setMemory] = useState<number[]>([]);
  const [paused, setPaused] = useState(false);
  const [last, setLast] = useState(Date.now());
  const names = useMemo<Record<string, string>>(() => {
    const labels: Record<string, string> = {};
    if (apps !== undefined) {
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
      listing && apps !== undefined
        ? apps.filter((a) => (a.name + " " + a.id).toLowerCase().includes(filter))
        : [],
    [listing, apps, filter]
  );
  const processes = useMemo<RunningProcess[]>(
    () =>
      tab === "Processes" && data !== undefined
        ? ordered(data.processes, names, filter, sort, desc)
        : [],
    [
      tab,
      data?.inspection,
      data?.sampleTime,
      data?.inspection ? undefined : data,
      names,
      filter,
      sort,
      desc
    ]
  );
  const pending = !listing && data?.inspection && data.sampleTime === undefined;
  const count = listing ? filtered.length : processes.length;
  const start = Math.min(offset, Math.max(0, Math.floor((count - 1) / limit) * limit));
  const selected = processes.find((p) => String(p.id) + "/" + p.name === selection);
  const packageId = listing
    ? selection
    : selected === undefined
      ? ""
      : selected.name.split(":")[0];
  const appName = names[packageId];
  const nameWidth = Math.max(6, Math.floor((area.width - 241) / 8));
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
    setLast(Date.now());
  }
  function details() {
    if (packageId === "") {
      return null;
    }
    return (
      <View className="tm-details">
        <View style={row}>
          <Text className="tm-title">
            {confirm ? "End background tasks?" : (appName ?? packageId)}
          </Text>
          <Button onClick={() => choose("")}>Close</Button>
        </View>
        {confirm ? (
          <Text>
            {"Android may restart " +
              appName +
              ". Unsaved background work may be lost."}
          </Text>
        ) : (
          <Text className="tm-caption">
            {selected === undefined
              ? packageId
              : selected.name + " · PID " + selected.id + " · " + selected.state}
          </Text>
        )}
        {selected !== undefined && !confirm ? (
          <Text>
            {"PSS  " +
              (selected.memory === undefined ? "—" : bytesText(selected.memory))}
          </Text>
        ) : null}
        {confirm ? (
          <View style={row}>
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
          </View>
        ) : appName !== undefined ? (
          <View style={row}>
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
          </View>
        ) : null}
      </View>
    );
  }
  function table() {
    return (
      <View className="tm-grow" style={{ minHeight: 0, flex: 1 }}>
        <View className={listing ? "tm-search tm-app-search" : "tm-search"} style={row}>
          <TextInput
            style={{ flex: 1, minWidth: 0, height: 40 }}
            placeholder={listing ? "Search apps" : "Search name, PID or state"}
            value={query}
            onChangeText={search}
          />
          {query !== "" ? (
            <Button onClick={() => search("")}>Clear</Button>
          ) : (
            <Text className="tm-caption">
              {pending
                ? data?.error
                  ? "Unavailable"
                  : "Reading…"
                : String(count) + (listing ? " apps" : " processes")}
            </Text>
          )}
        </View>
        {!listing ? (
          <View className="tm-columns" style={row}>
            {columns.map((col) => (
              <Pressable
                key={col}
                className={"tm-heading tm-" + col + (sort === col ? " tm-sorted" : "")}
                onPress={() => {
                  setDesc(col === sort ? !desc : col !== "Name");
                  setSort(col);
                  setOffset(0);
                }}
              >
                <Text>{col + (sort === col ? (desc ? " ↓" : " ↑") : "")}</Text>
              </Pressable>
            ))}
          </View>
        ) : null}
        <Rows
          width={area.width}
          tab={tab}
          start={start}
          count={count}
          names={names}
          appsMissing={apps === undefined}
          pending={pending}
          error={data?.error}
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
          <View className="tm-footer" style={row}>
            <Button
              disabled={start === 0}
              onClick={() => {
                choose("");
                setOffset(start - limit);
              }}
            >
              Previous
            </Button>
            <Text className="tm-caption">
              {String(start + 1) +
                "–" +
                Math.min(start + limit, count) +
                " of " +
                count}
            </Text>
            <Button
              disabled={start + limit >= count}
              onClick={() => {
                choose("");
                setOffset(start + limit);
              }}
            >
              Next
            </Button>
          </View>
        ) : null}
      </View>
    );
  }
  return (
    <main
      id="taskmgr-root"
      className="tm-root mui-compact"
      style={"height:" + area.height + "px"}
      onFrame={() => {
        if (
          listing ||
          (paused && !data?.reading) ||
          Date.now() - last < (data?.reading ? 450 : 2000)
        ) {
          return false;
        }
        refresh(false);
        return true;
      }}
    >
      <View className="tm-bar" style={row}>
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
      </View>
      <Tabs
        className="tm-tabs"
        value={tab}
        onChange={(_, name) => {
          setTab(name);
          search("");
        }}
      >
        {pages.map((name) => (
          <Tab key={name} value={name} label={name} />
        ))}
      </Tabs>
      {!listing && data === undefined ? (
        <Text className="tm-empty">Android could not read system activity.</Text>
      ) : null}
      {!listing && data !== undefined && (!data.inspection || data.error || paused) ? (
        <Text className="tm-status">
          {paused
            ? "Updates paused"
            : (data.error ??
              "Limited to this app. Full reports require DUMP permission and Usage Access.")}
        </Text>
      ) : null}
      {notice ? <Text className="tm-status">{notice}</Text> : null}
      {tab === "Processes" && data !== undefined ? (
        <View style={row} className="tm-gauges">
          <Gauge label={"App CPU"} value={cpu(data)} tone="tm-blue" />
          <Gauge label="Memory" value={ram(data)} tone="tm-green" />
          <Gauge
            label="Storage"
            value={(100 * (data.storage - data.available)) / data.storage}
            tone="tm-amber"
          />
        </View>
      ) : null}
      {tab === "Performance" ? (
        data !== undefined ? (
          <Performance data={data} load={load} memory={memory} />
        ) : null
      ) : (
        table()
      )}
    </main>
  );
});

function TaskRoot() {
  const area = useWindowDimensions();
  return <TaskManager width={area.width} height={area.height} />;
}

AppRegistry.registerComponent("TaskManager", () => TaskRoot);
AppRegistry.runApplication("TaskManager", { rootTag: 1 });

export function hostedView() {
  return renderApplication(1);
}
