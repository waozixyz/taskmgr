import { createRoot, useState } from "react";
import {
  Button,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  useWindowDimensions
} from "react-native";
import { monitor } from "./mobile";
import type { LauncherApp, MobileSample } from "./mobile";
import { bytesText, fixed, timeText } from "./model";

const styles = StyleSheet.create({
  page: { flex: 1, minHeight: 0, padding: 12, gap: 10 },
  actions: { flexDirection: "row", alignItems: "center", gap: 8 },
  title: { fontSize: 18, fontWeight: "bold" },
  detail: { fontSize: 13 },
  row: { paddingVertical: 10, gap: 5 },
  list: { flex: 1, minHeight: 0 },
  search: { minHeight: 42, paddingHorizontal: 10 }
});

function Performance({ data }: { data: MobileSample }) {
  return (
    <View style={styles.row}>
      <Text style={styles.title}>Device</Text>
      <Text>
        {bytesText(data.free)} available of {bytesText(data.total)} RAM
      </Text>
      {data.low ? <Text>Android reports low memory</Text> : null}
      <Text>
        {bytesText(data.available)} free of {bytesText(data.storage)} storage
      </Text>
      <Text>{data.cores} CPU cores</Text>
      <Text>Uptime {timeText(Math.floor(data.uptime / 1000))}</Text>
      <Text style={styles.title}>This app</Text>
      <Text>
        PID {data.pid} · {bytesText(data.pss)} proportional memory
      </Text>
      <Text>
        {data.cpu === undefined
          ? "Measuring CPU…"
          : fixed(data.cpu) + "% CPU (one core = 100%)"}
      </Text>
      <Text>CPU time {timeText(Math.floor(data.cpuTime / 1000))}</Text>
    </View>
  );
}

function TaskManager() {
  const area = useWindowDimensions();
  const [tab, setTab] = useState("Apps");
  const [query, setQuery] = useState("");
  const [notice, setNotice] = useState("");
  const [apps, setApps] = useState<LauncherApp[] | undefined>(() =>
    monitor.applications()
  );
  const [data, setData] = useState<MobileSample | undefined>(() => monitor.sample());
  const [paused, setPaused] = useState(false);
  const [last, setLast] = useState(Date.now());
  const needle = query.trim().toLowerCase();
  function refresh() {
    setNotice("");
    if (tab === "Apps") {
      setApps(monitor.applications());
    }
    setData(monitor.sample());
    setLast(Date.now());
  }
  function action(app: LauncherApp, settings: boolean) {
    const ok = settings ? monitor.settings(app.id) : monitor.open(app.id);
    setNotice(
      ok
        ? ""
        : "Android could not open " + app.name + ". Refresh the list and try again."
    );
  }
  function applications() {
    if (apps === undefined) {
      return <Text>Android could not list launchable applications.</Text>;
    }
    const shown = apps.filter(
      (app) =>
        app.name.toLowerCase().includes(needle) || app.id.toLowerCase().includes(needle)
    );
    return (
      <View>
        <Text>{shown.length} launchable apps</Text>
        {shown.map((app) => (
          <View key={app.id} style={styles.row}>
            <Text style={styles.title}>{app.name}</Text>
            <Text style={styles.detail}>{app.id}</Text>
            <View style={styles.actions}>
              <Button title="Open" onPress={() => action(app, false)} />
              <Button title="App info" onPress={() => action(app, true)} />
            </View>
          </View>
        ))}
      </View>
    );
  }
  function activity() {
    if (data === undefined) {
      return <Text>Android could not read system activity.</Text>;
    }
    if (tab === "Performance") {
      return <Performance data={data} />;
    }
    return (
      <View style={styles.row}>
        <Text>Android limits which running processes this app can see.</Text>
        {data.processes.map((process) => (
          <View key={process.id} style={styles.row}>
            <Text>{process.name}</Text>
            <Text>
              PID {process.id} · {process.foreground ? "Foreground" : "Background"}
            </Text>
          </View>
        ))}
      </View>
    );
  }
  return (
    <main
      id="taskmgr-root"
      style={"display:flex;flex-direction:column;height:" + area.height + "px"}
      onFrame={() => {
        if (tab === "Apps" || paused || Date.now() - last < 2000) {
          return false;
        }
        setData(monitor.sample());
        setLast(Date.now());
        return true;
      }}
    >
      <View style={styles.page}>
        <View style={styles.actions}>
          {["Apps", "Processes", "Performance"].map((name) => (
            <Button
              key={name}
              title={name}
              disabled={tab === name}
              onPress={() => {
                setTab(name);
                setNotice("");
              }}
            />
          ))}
        </View>
        <View style={styles.actions}>
          <Button title="Refresh" onPress={refresh} />
          {tab === "Apps" ? (
            <TextInput
              style={styles.search}
              placeholder="Filter apps"
              value={query}
              onChangeText={(value) => setQuery(value)}
            />
          ) : (
            <Button
              title={paused ? "Resume" : "Pause"}
              onPress={() => setPaused(!paused)}
            />
          )}
        </View>
        {notice ? <Text>{notice}</Text> : null}
        <ScrollView style={styles.list}>
          {tab === "Apps" ? applications() : activity()}
        </ScrollView>
      </View>
    </main>
  );
}

const render = createRoot(TaskManager);

export function hostedView() {
  return render();
}
